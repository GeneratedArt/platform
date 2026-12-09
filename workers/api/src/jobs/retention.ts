/**
 * Daily retention job (REL-309 #77), consumer database. Called from the
 * "0 4 * * *" branch of scheduled(). Gate: RETENTION_ENABLED=1; with
 * RETENTION_DRY_RUN=1 every rule counts and nothing is deleted. Log lines
 * carry rule names and counts only.
 *
 * Rules:
 *   resume_deletions   requests left 'requested' or 'failed' → finish them
 *   deferred_orders    participants' deferred phase (needs REPRINT_WINDOW_DAYS;
 *                      unset → alert, nothing deleted)
 *   stale_guests       guests idle > 30 days, no order / open checkout
 *                      (participants decide) → deleted like an account
 *   expired_sessions   expired or revoked > 1 day ago
 *   email_codes        past expiry
 *   order_lookups      older than 24 h
 *   drafts             past expiry
 */
import type { Env } from "../types";
import { randomId, nowSeconds } from "../consumer/session";
import { DELETION_PARTICIPANTS, openRequest, recordLedger, runImmediatePhase } from "../account/deletion";

export const GUEST_IDLE_S = 30 * 86400;
const DAY = 86400;

export interface RetentionResult {
  dry_run: boolean;
  counts: Record<string, number>;
  errors: number;
}

export async function runRetention(env: Env, now = nowSeconds()): Promise<RetentionResult | null> {
  if (env.RETENTION_ENABLED !== "1" || !env.CONSUMER_DB) return null;
  const db = env.CONSUMER_DB;
  const dryRun = env.RETENTION_DRY_RUN === "1";
  const runId = randomId(12);
  await db.prepare("INSERT INTO retention_runs (id, started_at, dry_run) VALUES (?, ?, ?)").bind(runId, now, dryRun ? 1 : 0).run();
  const counts: Record<string, number> = {};
  let errors = 0;
  let scanned = 0;

  async function rule(name: string, fn: () => Promise<number>) {
    try {
      counts[name] = await fn();
    } catch {
      errors += 1;
      counts[name] = -1;
      console.error(JSON.stringify({ level: "error", alert: true, msg: "retention_rule_failed", rule: name }));
    }
  }

  await rule("resume_deletions", async () => {
    const rows = (await db.prepare("SELECT id, account_ref, state, step FROM deletion_requests WHERE state IN ('requested','failed')").all<any>()).results ?? [];
    scanned += rows.length;
    if (dryRun) return rows.length;
    let n = 0;
    for (const r of rows) {
      await runImmediatePhase(env, r);
      n += 1;
    }
    return n;
  });

  await rule("deferred_orders", async () => {
    const days = Number(env.REPRINT_WINDOW_DAYS);
    const withDeferred = DELETION_PARTICIPANTS.filter((p) => p.deferred);
    if (!withDeferred.length) return 0;
    if (!env.REPRINT_WINDOW_DAYS || !Number.isInteger(days) || days < 0) {
      console.error(JSON.stringify({ level: "error", alert: true, msg: "reprint_window_unset" }));
      return 0;
    }
    let n = 0;
    for (const p of withDeferred) {
      const r = await p.deferred!(env, { now, reprintWindowDays: days, dryRun });
      n += r.deleted.length;
      if (dryRun) continue;
      await recordLedger(env, null, r.deleted, now);
      for (const accountId of r.released) {
        const pending = await db.prepare("SELECT deletion_state FROM accounts WHERE id = ?").bind(accountId).first<{ deletion_state: string }>();
        if (pending?.deletion_state !== "pending_orders") continue;
        let stillKept = false;
        for (const q of DELETION_PARTICIPANTS) if (q.keepsAccount && (await q.keepsAccount(env, accountId))) stillKept = true;
        if (stillKept) continue;
        await db.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId).run();
        await recordLedger(env, null, [{ kind: "account", id: accountId }], now);
        await db.prepare("UPDATE deletion_requests SET state = 'completed', completed_at = ? WHERE account_ref = ? AND state = 'deferred'").bind(now, accountId).run();
      }
    }
    return n;
  });

  await rule("stale_guests", async () => {
    const rows =
      (
        await db
          .prepare(
            `SELECT a.id FROM accounts a
             WHERE a.kind = 'guest' AND a.deletion_state = 'active'
               AND MAX(a.updated_at, COALESCE((SELECT MAX(last_seen_at) FROM sessions s WHERE s.account_id = a.id), 0)) < ?`,
          )
          .bind(now - GUEST_IDLE_S)
          .all<{ id: string }>()
      ).results ?? [];
    scanned += rows.length;
    let n = 0;
    for (const { id } of rows) {
      let blocked = false;
      for (const p of DELETION_PARTICIPANTS) if (p.blocksGuestPurge && (await p.blocksGuestPurge(env, id))) blocked = true;
      if (blocked) continue;
      n += 1;
      if (dryRun) continue;
      const { row } = await openRequest(env, id, null);
      await runImmediatePhase(env, row, { mail: false });
    }
    return n;
  });

  const purge = (name: string, count: string, del: string, ...binds: number[]) =>
    rule(name, async () => {
      const c = await db.prepare(count).bind(...binds).first<{ n: number }>();
      scanned += c?.n ?? 0;
      if (!dryRun && (c?.n ?? 0) > 0) await db.prepare(del).bind(...binds).run();
      return c?.n ?? 0;
    });
  await purge(
    "expired_sessions",
    "SELECT COUNT(*) n FROM sessions WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)",
    "DELETE FROM sessions WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)",
    now - DAY,
  );
  await purge("email_codes", "SELECT COUNT(*) n FROM email_challenges WHERE expires_at < ?1", "DELETE FROM email_challenges WHERE expires_at < ?1", now);
  await purge("order_lookups", "SELECT COUNT(*) n FROM order_lookups WHERE created_at < ?1", "DELETE FROM order_lookups WHERE created_at < ?1", now - DAY);
  await purge("drafts", "SELECT COUNT(*) n FROM drafts WHERE expires_at < ?1", "DELETE FROM drafts WHERE expires_at < ?1", now);

  const deleted = dryRun ? 0 : Object.values(counts).filter((v) => v > 0).reduce((a, b) => a + b, 0);
  await db
    .prepare("UPDATE retention_runs SET finished_at = ?, scanned = ?, deleted = ?, errors = ?, detail_json = ? WHERE id = ?")
    .bind(nowSeconds(), scanned, deleted, errors, JSON.stringify(counts), runId)
    .run();
  console.log(JSON.stringify({ level: "info", msg: "retention", dry_run: dryRun, counts, errors }));
  return { dry_run: dryRun, counts, errors };
}
