// Fail-safe refund (REL-406 #66). A job that fails for good at the
// supplier, an attention deadline (#67) or a missing master is refunded
// automatically, exactly once: the (order_id, job_id) row in auto_refunds
// is the claim, and the refund carries dedupe key auto:{order}:{job}, so
// onJobFailed, the workflow and sweepFailedJobs can all call autoRefund.
// Never while a dispute is open (#61).

import type { Env } from "../types";
import { findOrder, newId, type OrderRow } from "../db/orders";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { advanceOrderStatus } from "./status";
import { refundableMinor, requestRefund, RefundError } from "./refunds";
import { orderLines, unrefundedLines, type OrderLineRow } from "../db/orderLines";
import { hasOpenDispute } from "./disputes";

export type AutoRefundReason = "supplier_failure" | "attention_timeout" | "master_unavailable";
export type AutoRefundResult = "created" | "exists" | "blocked" | "nothing_owed";

const nowS = () => Math.floor(Date.now() / 1000);

/**
 * The prints of a job that prints only a part of its order again (#89), or
 * null when the job stands for everything that is still owed.
 */
export async function partOfOrder(db: D1Database, orderId: string, jobId: string): Promise<OrderLineRow[] | null> {
  const rows = (await db.prepare(`SELECT p.order_line_id AS id FROM production_job_lines p JOIN production_jobs j ON j.id = p.job_id WHERE p.job_id = ? AND j.kind = 'reprint'`).bind(jobId).all<{ id: string }>()).results ?? [];
  const mine = new Set(rows.map((r) => r.id));
  if (!mine.size || !(await unrefundedLines(db, orderId)).some((l) => !mine.has(l.id))) return null;
  return (await orderLines(db, orderId)).filter((l) => mine.has(l.id));
}

/** After a part was paid back, the order is where its other prints are. */
export async function backToOthers(env: Env, orderId: string, jobId: string): Promise<void> {
  const db = env.CONSUMER_DB!;
  if (!(await partOfOrder(db, orderId, jobId))) return;
  const x = await db.prepare(`SELECT COALESCE(SUM(state = 'delivered'), 0) AS delivered, COALESCE(SUM(state = 'shipped'), 0) AS shipped FROM production_jobs WHERE order_id = ?`).bind(orderId).first<{ delivered: number; shipped: number }>();
  const to = x!.shipped ? "shipped" : x!.delivered ? "delivered" : null;
  if (to && (await findOrder(db, orderId))?.status === "needs_attention") await advanceOrderStatus(env, orderId, to, { kind: "supplier", ref: jobId }, { code: "part_refunded" });
}

export async function autoRefund(env: Env, orderId: string, reason: AutoRefundReason, jobId: string): Promise<AutoRefundResult> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, orderId);
  if (!o || !o.payment_intent_id || o.captured_minor <= 0) return "nothing_owed";
  if (o.status === "disputed" || (await hasOpenDispute(db, orderId))) {
    commerceAlert("auto_refund_blocked", { order_id: orderId, job_id: jobId, reason: "dispute_open" });
    return "blocked";
  }
  const dedupe = `auto:${orderId}:${jobId}`;
  const claim = await db
    .prepare(`INSERT INTO auto_refunds (order_id, job_id, reason, refund_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(orderId, jobId, reason, `pending:${newId("rf")}`, nowS())
    .run();
  const prior = await db.prepare(`SELECT refund_id FROM auto_refunds WHERE order_id = ? AND job_id = ?`).bind(orderId, jobId).first<{ refund_id: string }>();
  if ((claim.meta.changes ?? 0) === 0 && prior && !prior.refund_id.startsWith("pending:")) return "exists";
  const part = await partOfOrder(db, orderId, jobId);
  if (part) return refundPart(env, o, reason, jobId, part);
  // The claimant (or a retry after a crash between claim and refund) asks
  // for what is still owed; the dedupe key keeps it to one row.
  const owedRow = await db
    .prepare(`SELECT COALESCE(SUM(amount_minor), 0) AS s FROM refunds WHERE payment_intent_id = ? AND state IN ('created', 'pending', 'succeeded') AND (dedupe_key IS NULL OR dedupe_key <> ?)`)
    .bind(o.payment_intent_id, dedupe)
    .first<{ s: number }>();
  const amount = o.captured_minor - (owedRow?.s ?? 0);
  const existing = await db.prepare(`SELECT id FROM refunds WHERE dedupe_key = ?`).bind(dedupe).first<{ id: string }>();
  if (!existing && amount <= 0) {
    await db.prepare(`UPDATE auto_refunds SET refund_id = 'none' WHERE order_id = ? AND job_id = ?`).bind(orderId, jobId).run();
    return "nothing_owed";
  }
  try {
    const row = existing
      ? { id: existing.id }
      : await requestRefund(env, {
          orderId,
          amountMinor: amount,
          reason: reason === "master_unavailable" ? "unfulfillable" : reason,
          requestedBy: "system",
          dedupeKey: dedupe,
        });
    await db.prepare(`UPDATE auto_refunds SET refund_id = ? WHERE order_id = ? AND job_id = ?`).bind(row.id, orderId, jobId).run();
    commerceLog("auto_refund", { order_id: orderId, job_id: jobId, refund_id: row.id, reason }, "info");
    return (claim.meta.changes ?? 0) === 1 ? "created" : "exists";
  } catch (e) {
    if (e instanceof RefundError && e.code === "dispute_open") {
      commerceAlert("auto_refund_blocked", { order_id: orderId, job_id: jobId, reason: "dispute_open" });
      return "blocked";
    }
    throw e;
  }
}

// A failed reprint of some prints pays back those prints, not the ones the
// buyer has. One refund per print, so an operator's refund of it counts too.
async function refundPart(env: Env, o: OrderRow, reason: AutoRefundReason, jobId: string, part: OrderLineRow[]): Promise<AutoRefundResult> {
  const db = env.CONSUMER_DB!;
  let first: string | null = null;
  try {
    for (const l of part) {
      const key = `auto:${o.id}:${jobId}:${l.line_no}`;
      const made = await db.prepare(`SELECT id FROM refunds WHERE dedupe_key = ? OR (order_line_id = ? AND state IN ('created', 'pending', 'succeeded')) LIMIT 1`).bind(key, l.id).first<{ id: string }>();
      const amount = Math.min(l.quantity * l.unit_amount_minor, await refundableMinor(db, o));
      if (!made && amount <= 0) continue;
      const id = made?.id ?? (await requestRefund(env, { orderId: o.id, amountMinor: amount, reason: reason === "master_unavailable" ? "unfulfillable" : reason, requestedBy: "system", dedupeKey: key, orderLineId: l.id })).id;
      first ??= id;
    }
  } catch (e) {
    if (!(e instanceof RefundError && e.code === "dispute_open")) throw e;
    commerceAlert("auto_refund_blocked", { order_id: o.id, job_id: jobId, reason: "dispute_open" });
    return "blocked";
  }
  const done = await db.prepare(`UPDATE auto_refunds SET refund_id = ? WHERE order_id = ? AND job_id = ? AND refund_id LIKE 'pending:%'`).bind(first ?? "none", o.id, jobId).run();
  commerceLog("auto_refund", { order_id: o.id, job_id: jobId, refund_id: first, reason, count: part.length }, "info");
  await backToOthers(env, o.id, jobId);
  return !first ? "nothing_owed" : (done.meta.changes ?? 0) === 1 ? "created" : "exists";
}

// A job the supplier cancelled without our request, or rejected for good.
// The job becomes `failed` (it never leaves it), the order leaves the
// fulfilment path, and the captured amount is refunded once.
export async function onJobFailed(env: Env, jobId: string, cause: string): Promise<AutoRefundResult | "no_job"> {
  const db = env.CONSUMER_DB!;
  const j = await db.prepare(`SELECT id, order_id, state FROM production_jobs WHERE id = ?`).bind(jobId).first<{ id: string; order_id: string; state: string }>();
  if (!j) return "no_job";
  if (j.state === "cancelled") return "nothing_owed"; // a cancellation we asked for settles its own refund
  const now = nowS();
  await db
    .prepare(`UPDATE production_jobs SET state = 'failed', last_error_code = COALESCE(last_error_code, ?), updated_at = ? WHERE id = ? AND state NOT IN ('delivered', 'cancelled', 'failed')`)
    .bind(cause.slice(0, 40), now, jobId)
    .run();
  const o = await findOrder(db, j.order_id);
  const actor = { kind: "supplier" as const, ref: jobId };
  // The other prints of the order are not cancelled with it (#89).
  const part = o ? await partOfOrder(db, o.id, jobId) : null;
  if (o && part && ["in_production", "in_hold", "submitting", "shipped"].includes(o.status)) await advanceOrderStatus(env, o.id, "needs_attention", actor, { code: cause });
  else if (o?.status === "in_production") await advanceOrderStatus(env, o.id, "cancelled", actor, { code: cause });
  else if (o && ["in_hold", "submitting", "shipped"].includes(o.status)) await advanceOrderStatus(env, o.id, "needs_attention", actor, { code: cause });
  return autoRefund(env, j.order_id, "supplier_failure", jobId);
}

// 5-minute cron: failed jobs (not a recoverable submit rejection) whose
// claim row is missing or unfinished.
export async function sweepFailedJobs(env: Env, limit = 20): Promise<number> {
  const db = env.CONSUMER_DB!;
  const rows = await db
    .prepare(
      `SELECT pj.id, pj.order_id FROM production_jobs pj
         LEFT JOIN auto_refunds a ON a.order_id = pj.order_id AND a.job_id = pj.id
        WHERE pj.state = 'failed' AND (a.order_id IS NULL OR a.refund_id LIKE 'pending:%')
          -- a submit rejection (address, asset, sku) is recoverable: #67 attention owns it
          AND COALESCE(pj.last_error_code, '') NOT LIKE 'rejected_%'
          AND NOT EXISTS (SELECT 1 FROM production_jobs n WHERE n.order_id = pj.order_id AND n.seq > pj.seq)
        ORDER BY pj.updated_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ id: string; order_id: string }>();
  let n = 0;
  for (const r of rows.results ?? []) {
    const res = await autoRefund(env, r.order_id, "supplier_failure", r.id);
    if (res === "created") n++;
  }
  return n;
}
