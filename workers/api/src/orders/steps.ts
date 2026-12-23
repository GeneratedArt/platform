// Order workflow steps (REL-503 #63). Each step is idempotent and re-reads
// D1, so a step that runs twice, or after a restart, changes nothing more.
// The Cloudflare Workflow class (src/orders/workflow.ts, after the
// toolchain bump in REL-002 #23) and the inline driver call the same steps.
// Params and results hold ids, keys, state names and timestamps only.

import { jobLines, orderLines } from "../db/orderLines";
import { notificationStatement } from "../notify/outbox";
import { dedupeKey, deliveryCheckDelayS } from "../notify/kinds";
import type { Env } from "../types";
import { findOrder, findSnapshot, type ProductionJobRow } from "../db/orders";
import { advanceOrderStatus } from "./status";
import { transitionStatements } from "./state";
import { submitJob, refreshJob, SubmitError, objectSha256 } from "../suppliers/jobs";
import type { SendMail } from "./notify";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { alert as opsAlert } from "../lib/alerts";
import { getSupplierClient } from "../suppliers";
import { SupplierError } from "../suppliers/types";
import { settleCancellation } from "./cancel";
import { fullyRefunded, settleOrder } from "./refunds";
import { clearWorkflowErrored } from "./workflow.errors";
import { onJobFailed } from "./failsafe";
import { openAttention, clearSupplierHold, type AttentionReason } from "./attention";

// An open cancellation (#66) for this order, if any.
async function openCancellationId(env: Env, orderId: string): Promise<string | null> {
  const r = await env.CONSUMER_DB!.prepare(`SELECT id FROM order_cancellations WHERE order_id = ? AND state IN ('requested', 'supplier_cancel_pending')`).bind(orderId).first<{ id: string }>();
  return r?.id ?? null;
}

export interface WorkflowParams {
  order_id: string;
  job_id: string;
}

export type StepEnd = { end: true; reason: string };
const end = (reason: string): StepEnd => ({ end: true, reason });
const log = (step: string, f: Record<string, string | number | null>) => commerceLog("order_step", { step, ...f });
const alert = commerceAlert;

export function holdSeconds(env: Env): number {
  const n = Number(env.ORDER_HOLD_MINUTES);
  return (Number.isFinite(n) && n >= 0 && n <= 120 ? n : 45) * 60;
}
export function pollSeconds(env: Env): number {
  const n = Number(env.SUPPLIER_POLL_HOURS);
  return (Number.isFinite(n) && n > 0 ? n : 6) * 3600;
}
export function graceSeconds(env: Env): number {
  const n = Number(env.DELIVERY_GRACE_DAYS);
  return (Number.isFinite(n) && n >= 0 ? n : 3) * 86400;
}

// Proposed default 1000 (10 %); the owner sets SUPPLIER_COST_ALERT_BP (#26).
export function costAlertBp(env: Env): number {
  const n = Number(env.SUPPLIER_COST_ALERT_BP || NaN);
  return Number.isFinite(n) && n >= 0 ? n : 1000;
}

async function job(db: D1Database, id: string) {
  return db.prepare(`SELECT * FROM production_jobs WHERE id = ?`).bind(id).first<ProductionJobRow>();
}
async function fulfilment(db: D1Database, id: string) {
  return db.prepare(`SELECT * FROM job_fulfilment WHERE job_id = ?`).bind(id).first<{ hold_until: number; master_copied_at: number | null; shipped_notified_at: number | null; estimated_delivery_at: number | null; ended_at: number | null }>();
}

// 1. load: proceed only for a paid (or held, or resubmitted) order with a
//    queued job; moves paid -> in_hold.
export async function stepLoad(env: Env, p: WorkflowParams): Promise<{ hold_until: number } | StepEnd> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, p.order_id);
  const j = await job(db, p.job_id);
  const f = await fulfilment(db, p.job_id);
  if (!o || !j || !f) return end("not_found");
  if (f.ended_at) return end("already_ended");
  // A disputed order keeps tracking a job already with the supplier
  // (#61); stepRecheck ends it before any submit.
  if (!["paid", "in_hold", "submitting", "in_production", "shipped", "needs_attention", "disputed"].includes(o.status)) return end(`order_${o.status}`);
  if (o.status === "paid") await advanceOrderStatus(env, o.id, "in_hold", { kind: "workflow", ref: j.id }, { job_id: j.id });
  return { hold_until: f.hold_until };
}

// 3. recheck after the hold: a cancel, dispute or refund ends it with no supplier call.
export async function stepRecheck(env: Env, p: WorkflowParams): Promise<{ ok: true } | StepEnd> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, p.order_id);
  const j = await job(db, p.job_id);
  if (!o || !j) return end("not_found");
  if (j.state === "cancel_requested" || j.state === "cancelled") return end("job_cancelled");
  // #60: the buyer typed another address on the payment page than the one we
  // quoted. Ask which is right; a resubmitted job has the answer.
  if (o.status === "in_hold" && j.state === "queued" && (await addressInDoubt(db, o.id, j.id))) {
    const now = Math.floor(Date.now() / 1000);
    const r = await db.prepare(`UPDATE production_jobs SET state = 'held', last_error_code = 'address_mismatch', updated_at = ? WHERE id = ? AND state = 'queued'`).bind(now, j.id).run();
    if ((r.meta.changes ?? 0) === 0) return end("job_cancelled"); // a cancel won
    await openAttention(env, o.id, j.id, "address", "address_mismatch");
    return end("address_mismatch");
  }
  if (["disputed", "cancel_requested", "cancelled", "refund_pending", "refunded", "refund_failed"].includes(o.status)) return end(`order_${o.status}`);
  // Refunded in full by any route, the provider's dashboard included, while
  // the order still waited: never print it.
  // The provider is asked too: after a restore (#80) our rows can be behind.
  // submitJob asks again right before it creates the order.
  if (j.state === "queued" && (await fullyRefunded(env, o))) {
    await db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state = 'queued'`).bind(Math.floor(Date.now() / 1000), j.id).run();
    return refundedInstead(env, p);
  }
  return { ok: true };
}

// The print was taken back because the buyer has the money: move the order on
// to refund_pending or refunded.
async function refundedInstead(env: Env, p: WorkflowParams): Promise<StepEnd> {
  await advanceOrderStatus(env, p.order_id, "needs_attention", { kind: "workflow", ref: p.job_id }, { code: "refunded_in_hold" });
  await settleOrder(env, p.order_id, { kind: "workflow", ref: p.job_id });
  alert("job_cancelled_refunded", { order_id: p.order_id, job_id: p.job_id });
  return end("refunded");
}

async function addressInDoubt(db: D1Database, orderId: string, jobId: string): Promise<boolean> {
  return !!(await db
    .prepare(
      `SELECT 1 AS x FROM order_events e WHERE e.order_id = ? AND e.kind = 'note' AND json_extract(e.detail_json, '$.code') = 'address_mismatch'
          AND NOT EXISTS (SELECT 1 FROM order_attention a WHERE a.order_id = e.order_id AND a.detail_code = 'address_mismatch' AND a.resolved_at IS NOT NULL)
          AND EXISTS (SELECT 1 FROM production_jobs j WHERE j.id = ? AND j.seq = 1) LIMIT 1`,
    )
    .bind(orderId, jobId)
    .first());
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 4. master-copy: draft -> masters/ordered/{order}/{sha}.{ext}, written once,
//    hash checked against the snapshot. Never re-renders.
export async function stepMasterCopy(env: Env, p: WorkflowParams): Promise<{ key: string } | StepEnd> {
  const db = env.CONSUMER_DB!;
  const lines = await jobLines(db, p.job_id);
  const bucket = env.CONSUMER_BUCKET;
  const fail = async (code: string) => {
    const o = (await findOrder(db, p.order_id))!;
    const now = Math.floor(Date.now() / 1000);
    const stmts = [db.prepare(`UPDATE production_jobs SET state = 'held', last_error_code = ?, updated_at = ? WHERE id = ? AND state = 'queued'`).bind(code, now, p.job_id)];
    if (o.status === "in_hold") stmts.push(...transitionStatements(db, { orderId: o.id, from: "in_hold", to: "needs_attention", version: o.version, actor: { kind: "workflow", ref: p.job_id }, detail: { code, failure_class: "asset" }, now }));
    await db.batch(stmts);
    alert("master_unavailable", { order_id: p.order_id, job_id: p.job_id, code });
    await openAttention(env, p.order_id, p.job_id, "master_unavailable", code); // #67: deadline, then refund
    return end("master_unavailable");
  };
  if (!bucket || !lines.length) return fail("master_unavailable");
  for (const l of lines) {
    const dest = l.ordered_master_key ?? "", want = l.master_sha256 ?? "";
    if (!dest.startsWith(`masters/ordered/${p.order_id}/`) || !l.master_key) return fail("master_unavailable");
    const existing = await bucket.head(dest);
    if (existing) {
      if (objectSha256(existing as never) !== want) return fail("master_hash_mismatch");
      continue;
    }
    const src = await bucket.get(l.master_key);
    if (!src) return fail("master_unavailable");
    const bytes = await src.arrayBuffer();
    if ((await sha256Hex(bytes)) !== want) return fail("master_hash_mismatch");
    await bucket.put(dest, bytes, { httpMetadata: { contentType: src.httpMetadata?.contentType ?? "image/png" }, customMetadata: { sha256: want } });
  }
  await db.prepare(`UPDATE job_fulfilment SET master_copied_at = COALESCE(master_copied_at, ?), updated_at = ? WHERE job_id = ?`).bind(Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000), p.job_id).run();
  return { key: lines[0].ordered_master_key! };
}

// 5. cost-check: a live supplier quote against the cost stored with the
//    order. Warns when it moved, up or down, by more than
//    SUPPLIER_COST_ALERT_BP. Never blocks: every failure is an outcome.
export type CostOutcome = "ok" | "drift" | "no_snapshot" | "unavailable" | "skipped";
export async function stepCostCheck(env: Env, p: WorkflowParams): Promise<{ cost: CostOutcome }> {
  const done = (cost: CostOutcome, code: string | null = null) => {
    log("cost_check", { order_id: p.order_id, job_id: p.job_id, outcome: cost, code });
    return { cost };
  };
  try {
    const db = env.CONSUMER_DB!;
    const j = await job(db, p.job_id);
    if (j?.state !== "queued") return done("skipped"); // resumed after the create began
    const snap = await findSnapshot(db, p.order_id);
    const was = JSON.parse(snap?.supplier_cost_json ?? "null") as { method: string; items_minor: number; shipping_minor: number; currency: string } | null;
    const before = was ? was.items_minor + was.shipping_minor : 0;
    if (!snap || !was || !(before > 0)) return done("no_snapshot");
    const [first, ...more] = (await jobLines(db, p.job_id)).map((l) => ({ sku: l.supplier_sku, copies: l.quantity }));
    // The stored cost is for the whole order; a job for part of it has none.
    if (!first || more.length + 1 !== (await orderLines(db, p.order_id)).length) return done("skipped", "part_of_order");
    const addr = await db.prepare(`SELECT ship_to_json FROM order_addresses WHERE order_id = ? AND seq = ?`).bind(p.order_id, j.address_seq).first<{ ship_to_json: string }>();
    const to = JSON.parse(addr!.ship_to_json) as { country: string; postal_code: string; region?: string };
    const quotes = await getSupplierClient(env).quote({
      ...first,
      ...(more.length ? { more_items: more } : {}),
      destination: { country: to.country, postal_code: to.postal_code, ...(to.region ? { region: to.region } : {}) },
      currency: was.currency,
    });
    const live = quotes.find((q) => q.method === was.method && q.currency === was.currency);
    if (!live) return done("unavailable", "no_quote");
    const after = live.items_minor + live.shipping_minor;
    if ((Math.abs(after - before) * 10_000) / before <= costAlertBp(env)) return done("ok");
    await opsAlert(env, { key: `supplier_cost_drift:${p.job_id}`, severity: "warn", summary: "supplier_cost_drift", fields: { order_id: p.order_id, job_id: p.job_id, expect: before, got: after, code: was.currency } });
    return done("drift");
  } catch (e) {
    return done("unavailable", e instanceof SupplierError ? e.code : "error");
  }
}

// 6. submit: job queued -> submitting in the same batch as the order's
//    in_hold -> submitting; then submitting -> in_production, or
//    needs_attention on a supplier refusal.
export async function stepSubmit(env: Env, p: WorkflowParams, now?: number): Promise<{ state: string } | StepEnd> {
  let r;
  try {
    r = await submitJob(env, p.job_id, {
      now,
      onSubmitting: async (d) => {
        const o = (await findOrder(d, p.order_id))!;
        if (o.status !== "in_hold") return [];
        return transitionStatements(d, { orderId: o.id, from: "in_hold", to: "submitting", version: o.version, actor: { kind: "workflow", ref: p.job_id }, now: now ?? Math.floor(Date.now() / 1000) });
      },
    });
  } catch (e) {
    if (e instanceof SubmitError) {
      log("submit", { order_id: p.order_id, job_id: p.job_id, outcome: e.code });
      if (e.code === "master_unavailable") return end("master_unavailable");
      throw e; // retried by the workflow / driver
    }
    throw e;
  }
  if (r.state === "submitted") {
    await advanceOrderStatus(env, p.order_id, "in_production", { kind: "workflow", ref: p.job_id }, { job_id: p.job_id });
    // A cancel that arrived while the create was in flight (#66): now that
    // the supplier order is known, ask the supplier to cancel it.
    const cx = await openCancellationId(env, p.order_id);
    if (cx) await settleCancellation(env, cx);
    return { state: "submitted" };
  }
  if (r.state !== "cancelled" && r.failure_code === "dispute_open") return end("order_disputed"); // held; the bank decides (#61)
  if (r.state === "cancelled") {
    if (r.failure_code === "refunded") return refundedInstead(env, p);
    if (r.failure_code === "dispute_lost") return end("order_disputed");
    const cx = await openCancellationId(env, p.order_id);
    if (cx) await settleCancellation(env, cx);
    return end("job_cancelled");
  }
  await advanceOrderStatus(env, p.order_id, "needs_attention", { kind: "supplier", ref: p.job_id }, { failure_class: r.failure_class ?? "other" });
  const cls = r.failure_class ?? "other";
  const reason: AttentionReason = cls === "address" || cls === "asset" ? cls : "other";
  await openAttention(env, p.order_id, p.job_id, reason, `rejected_${cls}`); // #67
  return end(`job_${r.state}`);
}

// 7. refresh: map supplier observations to order status, forward only.
export async function stepRefresh(env: Env, p: WorkflowParams, now = Math.floor(Date.now() / 1000), source: "poll" | "callback" | "sweeper" = "poll"): Promise<{ stage: string; delivered: boolean } | StepEnd> {
  const db = env.CONSUMER_DB!;
  const r = await refreshJob(env, p.job_id, source);
  if (source === "poll") await clearWorkflowErrored(env, p); // a restarted run got this far (#81 S5)
  const actor = { kind: "supplier" as const, ref: p.job_id };
  if (r.supplier_cancelled) {
    // Our cancellation confirmed (refund after the observed cancel), or a
    // supplier-side cancel we did not ask for: job failed, fail-safe refund.
    const cx = await openCancellationId(env, p.order_id);
    if (cx) await settleCancellation(env, cx);
    else await onJobFailed(env, p.job_id, "supplier_cancelled");
    return end("supplier_cancelled");
  }
  if (r.has_issue) {
    await advanceOrderStatus(env, p.order_id, "needs_attention", actor, { code: "supplier_issue" });
    await openAttention(env, p.order_id, p.job_id, "supplier_hold", "supplier_issue"); // #67; a second call changes nothing
  } else await clearSupplierHold(env, p.order_id);
  if (r.stage === "in_production") await advanceOrderStatus(env, p.order_id, "in_production", actor);
  if (r.stage === "shipped" || r.stage === "delivered") {
    await advanceOrderStatus(env, p.order_id, "in_production", actor);
    await advanceOrderStatus(env, p.order_id, "shipped", actor);
    const snap = (await findSnapshot(db, p.order_id))!;
    const shipped = await db.prepare(`SELECT MIN(shipped_at) s FROM shipments WHERE job_id = ?`).bind(p.job_id).first<{ s: number | null }>();
    const job = await db.prepare(`SELECT seq FROM production_jobs WHERE id = ?`).bind(p.job_id).first<{ seq: number }>();
    const est = (shipped?.s ?? now) + (snap.delivery_days_max ?? 10) * 86400;
    // #84: one delivery check after the latest estimate plus the delay; the
    // drain drops it if a delivered status arrives first.
    await db.batch([
      db.prepare(`UPDATE job_fulfilment SET estimated_delivery_at = COALESCE(estimated_delivery_at, ?), updated_at = ? WHERE job_id = ?`).bind(est, now, p.job_id),
      notificationStatement(db, { orderId: p.order_id, kind: "order_delivery_check", dedupeKey: dedupeKey.delivery_check(p.order_id, job?.seq ?? 1), now, sendAfter: est + deliveryCheckDelayS(env.DELIVERY_CHECK_DELAY_DAYS) }),
    ]);
  }
  if (r.stage === "delivered") {
    await markDelivered(env, p, "supplier", now);
    return { stage: "delivered", delivered: true };
  }
  const f = await fulfilment(db, p.job_id);
  if (r.stage === "shipped" && f?.estimated_delivery_at && now >= f.estimated_delivery_at + graceSeconds(env)) {
    await markDelivered(env, p, "estimate", now);
    return { stage: "delivered", delivered: true };
  }
  return { stage: r.stage, delivered: false };
}

async function markDelivered(env: Env, p: WorkflowParams, basis: "supplier" | "carrier" | "estimate", now: number) {
  const db = env.CONSUMER_DB!;
  const moved = await advanceOrderStatus(env, p.order_id, "delivered", { kind: basis === "estimate" ? "workflow" : "supplier", ref: p.job_id }, { basis });
  await db
    .prepare(`UPDATE job_fulfilment SET delivered_at = COALESCE(delivered_at, ?), delivered_basis = COALESCE(delivered_basis, ?), updated_at = ? WHERE job_id = ?`)
    .bind(now, basis, now, p.job_id)
    .run();
  if (basis === "estimate") await db.prepare(`UPDATE production_jobs SET state = 'delivered', updated_at = ? WHERE id = ? AND state = 'shipped'`).bind(now, p.job_id).run();
  return moved;
}

// 8. notify-shipped: once, after the first shipment.
export async function stepNotifyShipped(env: Env, p: WorkflowParams, sendMail: SendMail | null, statusUrl: (orderId: string) => string): Promise<"sent" | "already" | "deferred" | "not_shipped"> {
  const db = env.CONSUMER_DB!;
  const f = await fulfilment(db, p.job_id);
  if (f?.shipped_notified_at) return "already";
  const sh = await db.prepare(`SELECT supplier_shipment_id, carrier, tracking_url FROM shipments WHERE job_id = ? ORDER BY created_at LIMIT 1`).bind(p.job_id).first<{ supplier_shipment_id: string; carrier: string | null; tracking_url: string | null }>();
  if (!sh) return "not_shipped";
  if (!sendMail) {
    log("notify_shipped", { order_id: p.order_id, job_id: p.job_id, outcome: "deferred" });
    return "deferred";
  }
  const o = (await findOrder(db, p.order_id))!;
  const snap = (await findSnapshot(db, p.order_id))!;
  const r = await sendMail({
    template: "order_shipped",
    idempotencyKey: `shipped:${p.order_id}:${sh.supplier_shipment_id}`,
    to: snap.contact_email ?? "",
    params: { order_number: o.public_number, carrier: sh.carrier, tracking_url: sh.tracking_url, status_url: statusUrl(p.order_id) },
  }, env);
  if (!r.ok) return "deferred";
  await db.prepare(`UPDATE job_fulfilment SET shipped_notified_at = COALESCE(shipped_notified_at, ?), updated_at = ? WHERE job_id = ?`).bind(Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000), p.job_id).run();
  return "sent";
}

export async function stepFinish(env: Env, p: WorkflowParams, reason: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await env.CONSUMER_DB!.prepare(`UPDATE job_fulfilment SET ended_at = COALESCE(ended_at, ?), end_reason = CASE WHEN ended_at IS NULL THEN ? ELSE end_reason END, updated_at = ? WHERE job_id = ?`).bind(now, reason, now, p.job_id).run();
  log("finish", { order_id: p.order_id, job_id: p.job_id, outcome: reason });
}
