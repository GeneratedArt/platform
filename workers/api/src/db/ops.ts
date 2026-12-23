// Operational state in CONSUMER_DB (REL-604b #81): alert_state,
// ops_heartbeats, ops_counters (migration 0014_ops_alerts.sql).
// Times are unix seconds; counter buckets are unix minutes.

import type { D1Database } from "@cloudflare/workers-types";
import { errorCode, logEvent } from "../lib/log";

export type HeartbeatName = "sweeper" | "alert_eval" | "ledger_match" | "backup" | "retention";
export type CounterKind = "webhook_sig_fail" | "webhook_handler_error" | "supplier_callback_error" | "notification_failed";

export interface AlertStateRow {
  rule: string;
  state: "clear" | "firing";
  first_seen_at: number | null;
  last_fired_at: number | null;
  last_count: number | null;
  last_cleared_at: number | null;
}

export const COUNTER_RETENTION_SECONDS = 48 * 3600;

export async function beat(db: D1Database, name: HeartbeatName, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO ops_heartbeats (name, last_ok_at) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last_ok_at = excluded.last_ok_at")
    .bind(name, now)
    .run();
}

export async function heartbeats(db: D1Database): Promise<Record<string, number>> {
  const { results } = await db.prepare("SELECT name, last_ok_at FROM ops_heartbeats").all<{ name: string; last_ok_at: number }>();
  return Object.fromEntries(results.map((r) => [r.name, Number(r.last_ok_at)]));
}

// Bad webhook signatures cost a caller nothing, so a minute's bucket stops
// growing (and stops writing) here; every threshold is far below it.
export const COUNTER_BUCKET_MAX = 1000;

/** For the webhook and callback handlers (#60, #62, #84): one event, now. */
export async function bumpCounter(db: D1Database, kind: CounterKind, now: number, by = 1): Promise<void> {
  await db
    .prepare("INSERT INTO ops_counters (kind, bucket_min, count) VALUES (?, ?, ?) ON CONFLICT(kind, bucket_min) DO UPDATE SET count = count + excluded.count WHERE ops_counters.count < ?")
    .bind(kind, Math.floor(now / 60), by, COUNTER_BUCKET_MAX)
    .run();
}

/** bumpCounter for a request path: counting must never change the answer. */
export async function countEvent(db: D1Database | undefined, kind: CounterKind): Promise<void> {
  if (!db) return;
  try {
    await bumpCounter(db, kind, Math.floor(Date.now() / 1000));
  } catch (err) {
    logEvent("alert_eval", { ok: false, reason: "count_failed", rule: kind, error_code: errorCode(err) }, "error");
  }
}

/** Events of `kind` in the last `windowSeconds` (whole minute buckets). */
export async function counterSince(db: D1Database, kind: CounterKind, now: number, windowSeconds: number): Promise<number> {
  const from = Math.floor((now - windowSeconds) / 60) + 1;
  const n = await db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM ops_counters WHERE kind = ? AND bucket_min >= ?").bind(kind, from).first<number>("n");
  return Number(n ?? 0);
}

export async function pruneCounters(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM ops_counters WHERE bucket_min < ?").bind(Math.floor((now - COUNTER_RETENTION_SECONDS) / 60)).run();
}

export async function alertStates(db: D1Database): Promise<Record<string, AlertStateRow>> {
  const { results } = await db.prepare("SELECT * FROM alert_state").all<AlertStateRow>();
  return Object.fromEntries(results.map((r) => [r.rule, r]));
}

export async function putAlertState(db: D1Database, s: AlertStateRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO alert_state (rule, state, first_seen_at, last_fired_at, last_count, last_cleared_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(rule) DO UPDATE SET state = excluded.state, first_seen_at = excluded.first_seen_at,
         last_fired_at = excluded.last_fired_at, last_count = excluded.last_count, last_cleared_at = excluded.last_cleared_at`,
    )
    .bind(s.rule, s.state, s.first_seen_at, s.last_fired_at, s.last_count, s.last_cleared_at)
    .run();
}
