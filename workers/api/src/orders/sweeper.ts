// Reconciliation sweeper (REL-407a #64), cron `*/5 * * * *`.
//
// Four checks find the ways an order strands and repair each through the
// same idempotent function the primary path uses:
//   unclaimed  - awaiting_payment with an open session: re-fetch it; a paid
//                one goes through fulfilCheckout (the webhook's own claim);
//                also a second payment held back while a dispute was open,
//                and unpaid orders past their time to pay are closed
//   unstarted  - queued job of a paid order, hold over, no workflow start:
//                startOrderWorkflow ("already exists" is success)
//   submitting - job stuck in submitting: look up by reference, then
//                stepSubmit (which looks up before it creates); >1 supplier
//                order for one reference pages and changes nothing
//   refunds    - `created` rows re-run executeRefund with key refund:{id};
//                `pending` rows are read back and passed to applyRefundEvent;
//                refund and dispute events that had to wait are replayed
// No lock between overlapping runs: every repair is a conditional update or
// an idempotent call. Each check reads at most SWEEP_BATCH rows, oldest
// first. The run ends within about 60 s: each check may use its quarter plus
// what earlier checks left over, so one slow provider cannot take the time of
// the others. A row that throws is recorded and the rows behind it still run.
// Never expires anything on a local timer. Logs carry check, counts and ids only.

import type { Env } from "../types";
import { alert, type SummaryId } from "../lib/alerts";
import { errorCode } from "../lib/log";
import { commerceLog } from "../lib/commerceLog";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { getSupplierClient } from "../suppliers";
import { paymentResult } from "./telemetry";
import { fulfilCheckout } from "./claim";
import { afterClaim } from "./afterClaim";
import { restartIfFinished, startOrderWorkflow, WorkflowStartError, type WorkflowBinding } from "./start";
import { stepSubmit, holdSeconds } from "./steps";
import { executeRefund, applyRefundEvent } from "./refunds";
import { replayMoneyEvents } from "./moneyEvents";
import { payableSeconds } from "./handlers";
import { transitionStatements } from "./state";
import { newId } from "../db/orders";

export const CHECKS = ["unclaimed", "unstarted", "submitting", "refunds"] as const;
export type Check = (typeof CHECKS)[number];
export interface CheckResult {
  checked: number;
  repaired: number;
  alerts: number;
  /** unclaimed only: paid sessions the webhook never claimed. Alert rule W3 counts these. */
  missed?: number;
  error_code?: string;
}
export type SweepResult = Record<Check, CheckResult> & { run_id: string; alerts: number };

const RUN_BUDGET_MS = 60_000;
const DUP_SAMPLE = 20;
const DAY = 86_400;

function num(v: string | undefined, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}
export function sweepConfig(env: Env) {
  return {
    batch: Math.min(num(env.SWEEP_BATCH, 20), 100),
    unclaimedAfter: num(env.SWEEP_UNCLAIMED_AFTER_S, 180),
    unstartedAfter: num(env.SWEEP_UNSTARTED_AFTER_S, 600),
    submittingAfter: num(env.SWEEP_SUBMITTING_AFTER_S, 600),
    refundPendingAfter: num(env.SWEEP_REFUND_PENDING_AFTER_S, 3600),
    refundStuckAfter: num(env.REFUND_STUCK_ALERT_H, 240) * 3600,
  };
}

type Ctx = { env: Env; db: D1Database; now: number; cfg: ReturnType<typeof sweepConfig>; alerts: number; outOfTime: () => boolean };

/**
 * Runs `f` per row. One row that throws (a session or supplier order the
 * provider cannot return, say) must not strand the newer rows behind it, so
 * the first error is kept for the run record and the loop goes on.
 */
async function eachRow<T extends { order_id?: string; job_id?: string }>(ctx: Ctx, r: CheckResult, check: Check, rows: T[] | undefined, f: (row: T) => Promise<void>): Promise<void> {
  for (const row of rows ?? []) {
    if (ctx.outOfTime()) {
      r.error_code ??= "budget";
      return;
    }
    try {
      await f(row);
    } catch (e) {
      const code = errorCode(e) ?? "unknown";
      if (!r.error_code || r.error_code === "budget") r.error_code = `${check}:${code}`.slice(0, 60);
      commerceLog("sweeper_row_failed", { op: check, order_id: row.order_id, job_id: row.job_id, code }, "warn");
    }
  }
}

async function raise(ctx: Ctx, key: string, severity: "page" | "warn", summary: SummaryId, fields: Record<string, unknown>): Promise<void> {
  ctx.alerts++;
  await alert(ctx.env, { key, severity, summary, fields });
}

// ── 1. unclaimed sessions ───────────────────────────────────────────────────
export async function sweepUnclaimedSessions(ctx: Ctx): Promise<CheckResult> {
  const { db, now, cfg } = ctx;
  const rows = await db
    .prepare(
      `SELECT a.id, a.order_id, a.session_id FROM checkout_attempts a JOIN orders o ON o.id = a.order_id
        WHERE a.status = 'open' AND a.session_id IS NOT NULL AND a.created_at <= ? AND o.status = 'awaiting_payment'
        ORDER BY a.created_at LIMIT ?`,
    )
    .bind(now - cfg.unclaimedAfter, cfg.batch)
    .all<{ id: string; order_id: string; session_id: string }>();
  const r = { checked: 0, repaired: 0, alerts: 0, missed: 0 };
  const client = getPaymentClient(ctx.env);
  await eachRow(ctx, r, "unclaimed", rows.results, async (a) => {
    r.checked++;
    const s = await client.retrieveSession(a.session_id);
    if (s.status === "complete" && s.paymentStatus === "paid") {
      const { outcome, orderId } = await fulfilCheckout(ctx.env, db, s, "sweeper");
      if (outcome === "claimed" && orderId) {
        await afterClaim(ctx.env, db, orderId);
        r.repaired++;
        r.missed++;
        r.alerts++;
        await raise(ctx, `sweeper_repaired_claim:${orderId}`, "warn", "sweeper_repaired_claim", { order_id: orderId, check: "unclaimed" });
      } else if (outcome === "unfulfillable" || outcome === "surplus_refunded") {
        r.repaired++;
        r.missed++;
      }
      commerceLog("sweeper_claim", { order_id: a.order_id, outcome, source: "sweeper" }, "info");
    } else if (s.status === "expired") {
      // Read back from the provider, never a local timer: close the attempt.
      const u = await db
        .prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'open'`)
        .bind(now, a.id)
        .run();
      if ((u.meta.changes ?? 0) > 0) {
        r.repaired++;
        paymentResult(ctx.env, "expired");
      }
    }
  });
  // A second payment that arrived during a dispute (claim.ts surplus_held):
  // refund it through the same function once no dispute is open.
  const held = await db
    .prepare(
      `SELECT e.order_id, json_extract(e.detail_json, '$.session_id') AS session_id FROM order_events e
        WHERE e.kind = 'payment_event' AND json_extract(e.detail_json, '$.code') = 'surplus_held'
          AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.dedupe_key = 'auto:' || e.actor_ref)
          AND NOT EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = e.order_id AND d.closed_at IS NULL)
        ORDER BY e.id LIMIT ?`,
    )
    .bind(cfg.batch)
    .all<{ order_id: string; session_id: string }>();
  await eachRow(ctx, r, "unclaimed", held.results, async (h) => {
    r.checked++;
    const { outcome } = await fulfilCheckout(ctx.env, db, await client.retrieveSession(h.session_id), "sweeper");
    if (outcome === "surplus_refunded") r.repaired++;
    commerceLog("sweeper_claim", { order_id: h.order_id, outcome, source: "sweeper" }, "info");
  });
  return r;
}

// ── 2. jobs whose workflow never started ───────────────────────────────────
export async function sweepUnstartedJobs(ctx: Ctx): Promise<CheckResult> {
  const { env, db, now, cfg } = ctx;
  const r: CheckResult = { checked: 0, repaired: 0, alerts: 0 };
  const hold = holdSeconds(env);
  const rows = await db
    .prepare(
      `SELECT pj.id AS job_id, pj.order_id, f.workflow_started_at, f.workflow_instance_id FROM production_jobs pj
         JOIN orders o ON o.id = pj.order_id
         LEFT JOIN job_fulfilment f ON f.job_id = pj.id
        WHERE pj.state = 'queued' AND o.status IN ('paid', 'in_hold')
          AND COALESCE(f.hold_until, o.paid_at + ?) <= ?
        ORDER BY pj.created_at LIMIT ?`,
    )
    .bind(hold, now - cfg.unstartedAfter, cfg.batch)
    .all<{ job_id: string; order_id: string; workflow_started_at: number | null; workflow_instance_id: string | null }>();
  const binding = env.ORDER_WORKFLOW as WorkflowBinding | undefined;
  await eachRow(ctx, r, "unstarted", rows.results, async (j) => {
    if (j.workflow_started_at !== null) {
      // Started: repair only an instance the platform reports as dead. A
      // resubmitted job runs under its own instance id, not the job id.
      if (!binding?.get) return;
      r.checked++;
      try {
        const inst = await binding.get(j.workflow_instance_id ?? j.job_id);
        const { status } = await inst.status();
        if (status === "errored" || status === "terminated") {
          await inst.restart(); // every step is idempotent
          r.repaired++;
          commerceLog("sweeper_workflow_restarted", { job_id: j.job_id, state: status }, "warn");
        } else if (status === "complete" && (await restartIfFinished(env, j.job_id, now)) === "restarted") {
          r.repaired++;
          commerceLog("sweeper_workflow_restarted", { job_id: j.job_id, state: status }, "warn");
        }
      } catch (e) {
        commerceLog("sweeper_workflow_status_failed", { job_id: j.job_id, code: errorCode(e) }, "warn");
      }
      return;
    }
    r.checked++;
    try {
      const s = await startOrderWorkflow(env, j.job_id);
      // The id is taken: by a live instance whose start we did not record, or
      // by one that ran in a history a restore removed.
      if (s === "exists" && (await restartIfFinished(env, j.job_id, now)) === "unknown") {
        r.alerts++;
        await raise(ctx, `job_not_started:${j.job_id}`, "warn", "job_not_started", { order_id: j.order_id, job_id: j.job_id, check: "unstarted", error_code: "instance_unknown" });
        return;
      }
      r.repaired++;
    } catch (e) {
      const code = e instanceof WorkflowStartError ? e.code : errorCode(e);
      r.alerts++;
      await raise(ctx, `job_not_started:${j.job_id}`, "warn", "job_not_started", { order_id: j.order_id, job_id: j.job_id, check: "unstarted", error_code: code });
    }
  });
  // Paid with no job at all: page, no automatic action.
  const orphans = await db
    .prepare(
      `SELECT o.id FROM orders o WHERE o.status = 'paid' AND o.paid_at <= ?
          AND NOT EXISTS (SELECT 1 FROM production_jobs pj WHERE pj.order_id = o.id)
        ORDER BY o.paid_at LIMIT ?`,
    )
    .bind(now - cfg.unstartedAfter, cfg.batch)
    .all<{ id: string }>();
  for (const o of orphans.results ?? []) {
    r.checked++;
    r.alerts++;
    await raise(ctx, `paid_without_job:${o.id}`, "page", "paid_without_job", { order_id: o.id, check: "unstarted" });
  }
  return r;
}

// ── 3. jobs stuck in submitting ─────────────────────────────────────────────
export async function sweepStuckSubmitting(ctx: Ctx): Promise<CheckResult> {
  const { env, db, now, cfg } = ctx;
  const r: CheckResult = { checked: 0, repaired: 0, alerts: 0 };
  const rows = await db
    .prepare(
      `SELECT pj.id AS job_id, pj.order_id FROM production_jobs pj JOIN supplier_jobs sj ON sj.job_id = pj.id
        WHERE pj.state = 'submitting' AND COALESCE(sj.submitting_at, pj.updated_at) <= ?
        ORDER BY sj.submitting_at LIMIT ?`,
    )
    .bind(now - cfg.submittingAfter, cfg.batch)
    .all<{ job_id: string; order_id: string }>();
  const supplier = rows.results?.length ? getSupplierClient(env) : null;
  await eachRow(ctx, r, "submitting", rows.results, async (j) => {
    r.checked++;
    const found = await supplier!.findOrdersByReference(j.job_id);
    if (found.length > 1) {
      r.alerts++;
      await raise(ctx, `supplier_duplicate_order:${j.job_id}`, "page", "supplier_duplicate_order", { order_id: j.order_id, job_id: j.job_id, check: "submitting", count: found.length });
      return;
    }
    // One found: submitJob persists it with no create. None: it creates once
    // (lookup first, idempotency key = job id). The lease is long stale.
    try {
      const s = await stepSubmit(env, { order_id: j.order_id, job_id: j.job_id }, now);
      if (!("end" in s) || s.reason !== "master_unavailable") r.repaired++;
    } catch (e) {
      commerceLog("sweeper_submit_failed", { job_id: j.job_id, code: errorCode(e) }, "warn");
    }
  });
  // Sample recent submissions: exactly one supplier order per reference.
  const recent = await db
    .prepare(`SELECT job_id FROM supplier_jobs WHERE submitted_at IS NOT NULL AND submitted_at >= ? ORDER BY submitted_at DESC LIMIT ?`)
    .bind(now - DAY, DUP_SAMPLE)
    .all<{ job_id: string }>();
  if (recent.results?.length) {
    const sup = supplier ?? getSupplierClient(env);
    await eachRow(ctx, r, "submitting", recent.results, async (j) => {
      r.checked++;
      const n = (await sup.findOrdersByReference(j.job_id)).length;
      if (n > 1) {
        r.alerts++;
        await raise(ctx, `supplier_duplicate_order:${j.job_id}`, "page", "supplier_duplicate_order", { job_id: j.job_id, check: "submitting", count: n });
      }
    });
  }
  return r;
}

// ── 4. refunds not settled ──────────────────────────────────────────────────
async function stuckOncePerDay(ctx: Ctx, refundId: string): Promise<boolean> {
  const k = `sweep:refund_stuck:${refundId}`;
  try {
    if (await ctx.env.RATE_LIMIT.get(k)) return false;
    await ctx.env.RATE_LIMIT.put(k, "1", { expirationTtl: DAY });
  } catch {
    // KV outage: alert rather than stay quiet.
  }
  return true;
}

export async function sweepPendingRefunds(ctx: Ctx): Promise<CheckResult> {
  const { env, db, now, cfg } = ctx;
  const r: CheckResult = { checked: 0, repaired: 0, alerts: 0 };
  const rows = await db
    .prepare(
      `SELECT id, order_id, state, provider_refund_id, created_at FROM refunds
        WHERE state IN ('created', 'pending') AND created_at <= ? ORDER BY created_at LIMIT ?`,
    )
    .bind(now - cfg.refundPendingAfter, cfg.batch)
    .all<{ id: string; order_id: string; state: string; provider_refund_id: string | null; created_at: number }>();
  const client = rows.results?.length ? getPaymentClient(env) : null;
  await eachRow(ctx, r, "refunds", rows.results, async (row) => {
    r.checked++;
    try {
      if (row.state === "created") {
        // Same key refund:{id}; past 24 h executeRefund lists first.
        const res = await executeRefund(env, db, row.id);
        if (res !== "provider_error" && res !== "deferred" && res !== "skipped") r.repaired++;
      } else if (row.provider_refund_id) {
        const res = await applyRefundEvent(env, await client!.retrieveRefund(row.provider_refund_id));
        if (res.result === "applied") r.repaired++;
      }
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      commerceLog("sweeper_refund_provider_error", { refund_id: row.id, code: e.code }, "warn");
    }
    const after = await db.prepare(`SELECT state FROM refunds WHERE id = ?`).bind(row.id).first<{ state: string }>();
    if (after?.state === "failed") {
      r.alerts++;
      await raise(ctx, `refund_failed:${row.id}`, "warn", "refund_failed", { order_id: row.order_id, refund_id: row.id, check: "refunds" });
    } else if ((after?.state === "created" || after?.state === "pending") && row.created_at <= now - cfg.refundStuckAfter && (await stuckOncePerDay(ctx, row.id))) {
      r.alerts++;
      await raise(ctx, `refund_stuck:${row.id}`, "warn", "refund_stuck", { order_id: row.order_id, refund_id: row.id, check: "refunds" });
    }
  });
  return r;
}

async function closeUnpaidOrders(ctx: Ctx): Promise<CheckResult> {
  const { db, now, cfg } = ctx;
  const r: CheckResult = { checked: 0, repaired: 0, alerts: 0 };
  // The time to pay is over and every attempt was read back as expired: close
  // the order, so it no longer blocks a new one for the same proof. An attempt
  // still `creating` never gave the buyer a page; a day later it cannot be
  // paid. A payment that arrives anyway is refunded by the claim (#60).
  const over = now - payableSeconds(ctx.env);
  const unpaid = await db
    .prepare(
      `SELECT o.id, o.version FROM orders o WHERE o.status = 'awaiting_payment' AND o.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM checkout_attempts a WHERE a.order_id = o.id AND (a.status IN ('open', 'complete') OR (a.status = 'creating' AND a.created_at > ?)))
        ORDER BY o.created_at LIMIT ?`,
    )
    .bind(over, now - DAY, cfg.batch)
    .all<{ id: string; version: number }>();
  for (const o of unpaid.results ?? []) {
    r.checked++;
    const [u] = await db.batch(transitionStatements(db, { orderId: o.id, from: "awaiting_payment", to: "cancelled", version: o.version, actor: { kind: "sweeper" }, detail: { code: "payment_window_over" }, now }));
    if ((u.meta.changes ?? 0) > 0) r.repaired++;
  }
  return r;
}

const sum = (a: CheckResult, b: { checked: number; repaired: number }): CheckResult => ({ ...a, checked: a.checked + b.checked, repaired: a.repaired + b.repaired });

const RUNNERS: Record<Check, (ctx: Ctx) => Promise<CheckResult>> = {
  unclaimed: async (ctx) => sum(await sweepUnclaimedSessions(ctx), await closeUnpaidOrders(ctx)),
  unstarted: sweepUnstartedJobs,
  submitting: sweepStuckSubmitting,
  refunds: async (ctx) => sum(await sweepPendingRefunds(ctx), await replayMoneyEvents(ctx.env, { now: ctx.now, limit: ctx.cfg.batch })),
};

export async function runSweeper(env: Env, opts: { now?: number; clock?: () => number } = {}): Promise<SweepResult | "skipped"> {
  const db = env.CONSUMER_DB;
  if (!db || env.SWEEP_ENABLED === "0") return "skipped";
  const clock = opts.clock ?? (() => Date.now());
  const t0 = clock();
  const now = opts.now ?? Math.floor(t0 / 1000);
  const runId = newId("swp");
  await db.prepare(`INSERT INTO sweeper_runs (id, started_at) VALUES (?, ?)`).bind(runId, now).run();
  const ctx: Ctx = { env, db, now, cfg: sweepConfig(env), alerts: 0, outOfTime: () => false };
  const out = { run_id: runId } as SweepResult;
  let firstError: string | null = null;
  for (const [i, check] of CHECKS.entries()) {
    const until = t0 + (RUN_BUDGET_MS / CHECKS.length) * (i + 1);
    ctx.outOfTime = () => clock() > until;
    try {
      out[check] = await RUNNERS[check](ctx);
    } catch (e) {
      out[check] = { checked: 0, repaired: 0, alerts: 0, error_code: `${check}:${errorCode(e)}`.slice(0, 60) };
    }
    const code = out[check].error_code;
    if (!code) continue;
    if (!firstError || firstError === "budget") firstError = code;
    if (code === "budget") continue;
    ctx.alerts++;
    await alert(env, { key: `sweeper_failed:${check}`, severity: "page", summary: "sweeper_failed", fields: { check, error_code: code } });
  }
  out.alerts = ctx.alerts;
  await db
    .prepare(
      `UPDATE sweeper_runs SET finished_at = ?, unclaimed_checked = ?, unclaimed_repaired = ?, unstarted_checked = ?, unstarted_repaired = ?,
         submitting_checked = ?, submitting_repaired = ?, refunds_checked = ?, refunds_repaired = ?, alerts = ?, error_code = ? WHERE id = ?`,
    )
    .bind(
      Math.floor(clock() / 1000),
      // Not `repaired`: closing an expired, unpaid session is no webhook failure.
      out.unclaimed.checked, out.unclaimed.missed ?? 0, out.unstarted.checked, out.unstarted.repaired,
      out.submitting.checked, out.submitting.repaired, out.refunds.checked, out.refunds.repaired,
      ctx.alerts, firstError, runId,
    )
    .run();
  commerceLog("sweeper_run", {
    count: CHECKS.reduce((n, c) => n + out[c].repaired, 0),
    checked: CHECKS.reduce((n, c) => n + out[c].checked, 0),
    errors: firstError ? 1 : 0,
  }, firstError ? "warn" : "info");
  return out;
}

/** Daily: keep 14 days of runs (no personal data in them). */
export async function pruneSweeperRuns(db: D1Database, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const r = await db.prepare(`DELETE FROM sweeper_runs WHERE started_at < ?`).bind(now - 14 * DAY).run();
  return r.meta.changes ?? 0;
}
