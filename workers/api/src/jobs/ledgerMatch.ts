// REL-407b (#79): daily ledger match. Lists provider objects for a moving
// window and compares them with D1 in both directions; every difference
// becomes a ledger_mismatches row (deduped) and a new critical one raises
// an alert. Read-only against money and production: the only writes are
// ledger_runs and ledger_mismatches; no create, refund, cancel or expire.
//
// Paging stops at a page budget; the cursor is kept in ledger_runs and the
// next tick (*/5) resumes the run. One `running` row at a time (unique
// index). A run older than 30 min still `running` is marked failed.

import type { Env } from "../types";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { getSupplierClient } from "../suppliers";
import { SupplierError } from "../suppliers/types";
import { alert } from "../lib/alerts";
import { commerceLog } from "../lib/commerceLog";
import { checkDispute, checkJob, checkOurDispute, checkOurPayment, checkOurRefund, checkPayment, checkRefund, checkRefundSum, checkSupplierOrder, type D1Job, type D1Order, type D1Refund, type Mismatch } from "./ledgerRules";

const OVERLAP_S = 72 * 3600;
const LAG_S = 600;
const STALE_S = 26 * 3600;
const RUN_TIMEOUT_S = 30 * 60;
const JOB_PAGE = 50;
// One tick stays under the 1,000 D1 queries and subrequests an invocation may
// make: at most this many objects, plus the page in hand, at up to 3 queries.
const OBJECT_BUDGET = 200;
const PHASES = ["payments", "refunds", "disputes", "our_payments", "our_refunds", "our_disputes", "jobs", "supplier"] as const;
type Phase = (typeof PHASES)[number];
interface Cursor {
  phase: Phase;
  cursor: string | null;
}
interface RunRow {
  id: string;
  started_at: number;
  window_start: number;
  window_end: number;
  state: string;
  cursor_json: string | null;
  payment_objects: number;
  supplier_objects: number;
  opened: number;
}

export function ledgerEnabled(env: Env): boolean {
  return env.LEDGER_MATCH_ENABLED === "1" && !!env.CONSUMER_DB;
}
const newRunId = () => "lr_" + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
const newMismatchId = () => "lm_" + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");

async function windowFor(db: D1Database, now: number, override?: { start?: number; end?: number }): Promise<{ start: number; end: number }> {
  // Never past the lag: a run into the future would count as covering it.
  const end = Math.min(override?.end ?? now - LAG_S, now - LAG_S);
  if (override?.start !== undefined) return { start: override.start, end };
  // From where the finished runs stop covering time without a gap. An
  // operator's run over a later window must not make this one skip days.
  const runs = await db.prepare(`SELECT window_start AS s, window_end AS e FROM ledger_runs WHERE state = 'ok' ORDER BY window_start`).all<{ s: number; e: number }>();
  const first = await db.prepare(`SELECT MIN(created_at) AS c FROM orders`).first<{ c: number | null }>();
  const from = Math.min(first?.c ?? end - OVERLAP_S, end - OVERLAP_S);
  let covered: number | null = null;
  for (const r of runs.results ?? []) if (r.s <= (covered ?? first?.c ?? r.s)) covered = Math.max(covered ?? r.e, r.e);
  return { start: covered === null ? from : covered - OVERLAP_S, end };
}

async function record(env: Env, runId: string, ms: Mismatch[], now: number): Promise<number> {
  const db = env.CONSUMER_DB!;
  let opened = 0;
  for (const m of ms) {
    const prior = await db.prepare(`SELECT id, state, resolved_reason, actual_json FROM ledger_mismatches WHERE dedupe_key = ?`).bind(m.dedupe_key).first<{ id: string; state: string; resolved_reason: string | null; actual_json: string | null }>();
    const actual = m.actual ? JSON.stringify(m.actual) : null;
    if (prior && prior.state === "resolved" && (prior.resolved_reason !== "operator" || prior.actual_json !== actual)) {
      // It was gone, or an operator settled other facts: open again, and say so.
      await db
        .prepare(`UPDATE ledger_mismatches SET state = 'open', resolved_reason = NULL, last_seen_at = ?, run_id = ?, expected_json = ?, actual_json = ? WHERE id = ?`)
        .bind(now, runId, m.expected ? JSON.stringify(m.expected) : null, actual, prior.id)
        .run();
      opened++;
      await announce(env, m);
      continue;
    }
    if (prior) {
      await db
        .prepare(`UPDATE ledger_mismatches SET last_seen_at = ?, run_id = ? WHERE id = ?`)
        .bind(now, runId, prior.id)
        .run();
      continue;
    }
    await db
      .prepare(
        `INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, order_id, job_id, provider_ref, expected_json, actual_json, object_at, first_seen_at, last_seen_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open') ON CONFLICT (dedupe_key) DO NOTHING`,
      )
      .bind(newMismatchId(), m.dedupe_key, runId, m.kind, m.severity, m.provider, m.order_id, m.job_id, m.provider_ref, m.expected ? JSON.stringify(m.expected) : null, actual, m.object_at, now, now)
      .run();
    opened++;
    await announce(env, m);
  }
  return opened;
}
async function announce(env: Env, m: Mismatch): Promise<void> {
  if (m.severity === "critical") await alert(env, { key: `ledger_mismatch:${m.kind}`, severity: "page", summary: "ledger_mismatch", fields: { check: m.kind, order_id: m.order_id, job_id: m.job_id } });
  commerceLog("ledger_mismatch", { type: m.kind, order_id: m.order_id, job_id: m.job_id, state: m.severity }, m.severity === "critical" ? "error" : "warn");
}

/** Null when the provider says it does not have it; any other failure throws. */
async function ifFound<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof PaymentError && e.code === "not_found") return null;
    throw e;
  }
}

const orderCols = `id, status, payment_intent_id, captured_minor, currency`;

async function phasePage(env: Env, run: RunRow, c: Cursor, live: boolean, now: number): Promise<{ ms: Mismatch[]; next: string | null; pay: number; sup: number; reverse?: "ok" | "not_supported" | "failed" }> {
  const db = env.CONSUMER_DB!;
  const w = { gte: run.window_start, lt: run.window_end, cursor: c.cursor };
  const out: Mismatch[] = [];
  if (c.phase === "payments") {
    const page = await getPaymentClient(env).listPayments(w);
    for (const p of page.items) {
      const byPi = await db.prepare(`SELECT ${orderCols} FROM orders WHERE payment_intent_id = ?`).bind(p.id).first<D1Order>();
      const byId = !byPi && p.orderId ? await db.prepare(`SELECT ${orderCols} FROM orders WHERE id = ?`).bind(p.orderId).first<D1Order>() : null;
      const back = byPi ? null : await db.prepare(`SELECT SUM(amount_minor) AS s FROM refunds WHERE payment_intent_id = ? AND state IN ('created', 'pending', 'succeeded')`).bind(p.id).first<{ s: number | null }>();
      out.push(...checkPayment(p, byPi, byId, live, back?.s ?? 0));
    }
    return { ms: out, next: page.next, pay: page.items.length, sup: 0 };
  }
  if (c.phase === "refunds") {
    const client = getPaymentClient(env);
    const page = await client.listRefundsCreated(w);
    const pis = new Set<string>();
    for (const r of page.items) {
      let row = await db.prepare(`SELECT id, order_id, provider_refund_id, state, amount_minor FROM refunds WHERE provider_refund_id = ?`).bind(r.id).first<D1Refund>();
      if (!row && r.metadata?.refund_id) row = await db.prepare(`SELECT id, order_id, provider_refund_id, state, amount_minor FROM refunds WHERE id = ?`).bind(r.metadata.refund_id).first<D1Refund>();
      out.push(...checkRefund(r, row, live));
      if (r.paymentIntentId) pis.add(r.paymentIntentId);
    }
    for (const pi of pis) {
      const order = await db.prepare(`SELECT ${orderCols} FROM orders WHERE payment_intent_id = ?`).bind(pi).first<D1Order>();
      if (!order) continue;
      const all = await client.listRefunds(pi);
      const sum = all.filter((x) => x.status === "succeeded").reduce((s, x) => s + x.amountMinor, 0);
      out.push(...checkRefundSum(order, sum, page.items.find((x) => x.paymentIntentId === pi)?.created ?? null));
    }
    return { ms: out, next: page.next, pay: page.items.length, sup: 0 };
  }
  if (c.phase === "disputes") {
    const page = await getPaymentClient(env).listDisputesCreated(w);
    for (const d of page.items) {
      const flagged = !!(await db.prepare(`SELECT 1 AS x FROM disputes WHERE id = ?`).bind(d.id).first());
      const order = d.paymentIntentId ? await db.prepare(`SELECT ${orderCols} FROM orders WHERE payment_intent_id = ?`).bind(d.paymentIntentId).first<D1Order>() : null;
      out.push(...checkDispute(d, flagged, order, live));
    }
    return { ms: out, next: page.next, pay: page.items.length, sup: 0 };
  }
  if (c.phase === "our_payments" || c.phase === "our_refunds" || c.phase === "our_disputes") {
    const client = getPaymentClient(env);
    // Ids are unique and stable, so they are the cursor. Open disputes are
    // read at any age: one can stay open for months.
    const page = <T extends { id: string }>(sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds, c.cursor ?? "", JOB_PAGE).all<T>().then((r) => r.results ?? []);
    let rows: { id: string }[];
    if (c.phase === "our_payments") {
      const orders = await page<D1Order & { paid_at: number }>(`SELECT ${orderCols}, paid_at FROM orders WHERE payment_intent_id IS NOT NULL AND paid_at >= ? AND paid_at < ? AND id > ? ORDER BY id LIMIT ?`, w.gte, w.lt);
      for (const o of orders) out.push(...checkOurPayment(o, await ifFound(client.retrievePayment(o.payment_intent_id!))));
      rows = orders;
    } else if (c.phase === "our_refunds") {
      const refunds = await page<D1Refund & { created_at: number }>(`SELECT id, order_id, provider_refund_id, state, amount_minor, created_at FROM refunds WHERE provider_refund_id IS NOT NULL AND created_at >= ? AND created_at < ? AND id > ? ORDER BY id LIMIT ?`, w.gte, w.lt);
      for (const r of refunds) out.push(...checkOurRefund(r, !!(await ifFound(client.retrieveRefund(r.provider_refund_id!)))));
      rows = refunds;
    } else {
      const open = await page<{ id: string; order_id: string; status: string; opened_at: number }>(`SELECT id, order_id, status, opened_at FROM disputes WHERE closed_at IS NULL AND id > ? ORDER BY id LIMIT ?`);
      for (const d of open) out.push(...checkOurDispute(d, await ifFound(client.retrieveDispute(d.id))));
      rows = open;
    }
    return { ms: out, next: rows.length === JOB_PAGE ? rows[rows.length - 1].id : null, pay: rows.length, sup: 0 };
  }
  if (c.phase === "jobs") {
    const [cAt, cId] = c.cursor ? c.cursor.split("|") : [null, null];
    const rows = await db
      .prepare(
        `SELECT id, order_id, state, supplier_order_id, created_at FROM production_jobs
          WHERE created_at >= ? AND created_at < ? AND (supplier_order_id IS NOT NULL OR state IN ('submitted', 'in_production', 'shipped', 'delivered', 'cancelled', 'failed'))
            AND (? IS NULL OR created_at > ? OR (created_at = ? AND id > ?))
          ORDER BY created_at, id LIMIT ?`,
      )
      .bind(run.window_start, run.window_end, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cId, JOB_PAGE)
      .all<D1Job>();
    const jobs = rows.results ?? [];
    const sup = getSupplierClient(env);
    for (const j of jobs) out.push(...checkJob(j, await sup.findOrdersByReference(j.id)));
    const last = jobs[jobs.length - 1];
    return { ms: out, next: jobs.length === JOB_PAGE && last ? `${last.created_at}|${last.id}` : null, pay: 0, sup: jobs.length };
  }
  // supplier: theirs to ours, if the supplier can list by date (D7).
  const sup = getSupplierClient(env);
  if (!sup.listOrders) return { ms: [], next: null, pay: 0, sup: 0, reverse: "not_supported" };
  let page;
  try {
    page = await sup.listOrders(w);
  } catch (e) {
    if (e instanceof SupplierError && e.code === "unsupported") return { ms: [], next: null, pay: 0, sup: 0, reverse: "not_supported" };
    throw e;
  }
  for (const o of page.items) {
    const known = !!(await db.prepare(`SELECT 1 AS x FROM production_jobs WHERE id = ?`).bind(o.reference).first());
    out.push(...checkSupplierOrder(o, known));
  }
  return { ms: out, next: page.next, pay: 0, sup: page.items.length, reverse: page.next ? undefined : "ok" };
}

export type LedgerResult = { run_id: string; state: "ok" | "partial" | "failed"; opened: number; cleared: number } | "disabled" | "run_in_progress";

// One tick: resume a partial run, else start one if `start` (the daily
// cron, or an operator) asks for it.
export async function runLedgerMatch(env: Env, opts: { now?: number; start?: boolean; pageBudget?: number; window?: { start?: number; end?: number } } = {}): Promise<LedgerResult | "idle"> {
  if (!ledgerEnabled(env)) return "disabled";
  const db = env.CONSUMER_DB!;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const budget = opts.pageBudget ?? 40;
  await db.prepare(`UPDATE ledger_runs SET state = 'failed', finished_at = ?, error = 'timeout' WHERE state = 'running' AND started_at < ?`).bind(now, now - RUN_TIMEOUT_S).run();

  let run = await db.prepare(`SELECT * FROM ledger_runs WHERE state = 'partial' ORDER BY started_at DESC LIMIT 1`).first<RunRow>();
  if (run) {
    const r = await db.prepare(`UPDATE ledger_runs SET state = 'running' WHERE id = ? AND state = 'partial'`).bind(run.id).run().catch(() => null);
    if (!r || (r.meta.changes ?? 0) === 0) return "run_in_progress";
  } else {
    if (!opts.start) return "idle";
    const w = await windowFor(db, now, opts.window);
    const id = newRunId();
    try {
      await db.prepare(`INSERT INTO ledger_runs (id, started_at, window_start, window_end, state, cursor_json) VALUES (?, ?, ?, ?, 'running', ?)`).bind(id, now, w.start, w.end, JSON.stringify({ phase: "payments", cursor: null })).run();
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error).message))) return "run_in_progress";
      throw e;
    }
    run = (await db.prepare(`SELECT * FROM ledger_runs WHERE id = ?`).bind(id).first<RunRow>())!;
  }

  const live = env.ENVIRONMENT === "production";
  let c: Cursor = run.cursor_json ? JSON.parse(run.cursor_json) : { phase: "payments", cursor: null };
  let pages = 0;
  let opened = 0;
  let pay = 0;
  let sup = 0;
  let reverse: "ok" | "not_supported" | "failed" | null = null;
  try {
    while (pages < budget && pay + sup < OBJECT_BUDGET) {
      const r = await phasePage(env, run, c, live, now);
      pages++;
      opened += await record(env, run.id, r.ms, now);
      pay += r.pay;
      sup += r.sup;
      if (r.reverse) reverse = r.reverse;
      if (r.next) c = { phase: c.phase, cursor: r.next };
      else {
        const i = PHASES.indexOf(c.phase);
        if (i === PHASES.length - 1) {
          c = { phase: c.phase, cursor: null };
          // Complete: clear what this window re-checked and no longer sees.
          const cl = await db
            .prepare(
              `UPDATE ledger_mismatches SET state = 'resolved', resolved_reason = 'cleared'
                WHERE state IN ('open', 'acknowledged') AND last_seen_at < ? AND (object_at >= ? AND object_at < ? OR kind = 'dispute_state_mismatch')`,
            )
            .bind(run.started_at, run.window_start, run.window_end)
            .run();
          const cleared = cl.meta.changes ?? 0;
          await db
            .prepare(
              `UPDATE ledger_runs SET state = 'ok', finished_at = ?, cursor_json = NULL, payment_objects = payment_objects + ?, supplier_objects = supplier_objects + ?, opened = opened + ?, cleared = ?, supplier_reverse = COALESCE(?, supplier_reverse) WHERE id = ?`,
            )
            .bind(now, pay, sup, opened, cleared, reverse, run.id)
            .run();
          commerceLog("ledger_run", { state: "ok", count: opened }, "info");
          return { run_id: run.id, state: "ok", opened, cleared };
        }
        c = { phase: PHASES[i + 1], cursor: null };
      }
    }
    await db
      .prepare(`UPDATE ledger_runs SET state = 'partial', cursor_json = ?, payment_objects = payment_objects + ?, supplier_objects = supplier_objects + ?, opened = opened + ?, supplier_reverse = COALESCE(?, supplier_reverse) WHERE id = ?`)
      .bind(JSON.stringify(c), pay, sup, opened, reverse, run.id)
      .run();
    return { run_id: run.id, state: "partial", opened, cleared: 0 };
  } catch (e) {
    const code = (e as { code?: string }).code ?? "error";
    // Keep the cursor: the next tick resumes from the page that failed.
    await db
      .prepare(`UPDATE ledger_runs SET state = 'partial', cursor_json = ?, payment_objects = payment_objects + ?, supplier_objects = supplier_objects + ?, opened = opened + ?, error = ? WHERE id = ?`)
      .bind(JSON.stringify(c), pay, sup, opened, String(code).slice(0, 60), run.id)
      .run();
    await alert(env, { key: "ledger_match_failed", severity: "warn", summary: "ledger_match_failed", fields: { check: c.phase, error_code: String(code).slice(0, 40) } });
    return { run_id: run.id, state: "failed", opened, cleared: 0 };
  }
}

// No `ok` run for 26 h: one alert a day.
export async function checkLedgerStale(env: Env, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!ledgerEnabled(env)) return false;
  const db = env.CONSUMER_DB!;
  const last = await db.prepare(`SELECT MAX(finished_at) AS f FROM ledger_runs WHERE state = 'ok'`).first<{ f: number | null }>();
  const first = await db.prepare(`SELECT MIN(started_at) AS s FROM ledger_runs`).first<{ s: number | null }>();
  const since = last?.f ?? first?.s ?? null;
  if (since === null || now - since < STALE_S) return false;
  // At most one page per 24 h, measured on the same clock as the check (a
  // calendar-day key would page twice a minute apart across UTC midnight).
  const k = "ledger:stale:last";
  const prev = Number(await env.RATE_LIMIT.get(k));
  if (prev && now - prev < 86400) return false;
  await env.RATE_LIMIT.put(k, String(now), { expirationTtl: 86400 });
  await alert(env, { key: "ledger_match_stale", severity: "page", summary: "ledger_match_stale", fields: { count: Math.floor((now - since) / 3600) } });
  return true;
}
