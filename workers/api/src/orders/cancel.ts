// Conditional cancellation (REL-406 #66).
//
// Cancel and submit compete on one conditional update of the job row:
// submit runs `UPDATE production_jobs SET state='submitting' WHERE id=? AND
// state='queued'` (#62); cancel runs the mirror `SET state='cancel_requested'
// WHERE id=? AND state IN ('queued','held')`. D1 applies one at a time, so
// exactly one changes the row. A job that never reached the supplier is
// cancelled and refunded at once. Once a supplier order exists, we ask the
// supplier to cancel and refund only after a re-fetch shows it cancelled:
// no refund row exists for a cancellation while the supplier holds a live
// order for that job. Unknown outcomes stay pending and the 5-minute cron
// settles them.

import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { findOrder, findSnapshot, newId, type OrderRow } from "../db/orders";
import { checkRateLimit } from "../lib/rateLimit";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { getSupplierClient } from "../suppliers";
import { SupplierError } from "../suppliers/types";
import { adoptLostOrder } from "./adopt";
import { refreshJob, SubmitError } from "../suppliers/jobs";
import { transitionStatements, type ActorKind, type OrderStatus } from "./state";
import { refundableMinor, requestRefund, settleOrder, standingRefund } from "./refunds";
import { hasOpenDispute } from "./disputes";
import { orderMailer } from "./mailer";
import { mintStatusLink } from "./links";
import { orderCancelled } from "./templates/order_cancelled";
import { cancelUnpaidOrder, type UnpaidOutcome } from "./unpaid";

export type RequestedBy = "customer" | "system" | "ops";
export type CancelReasonCode = "changed_mind" | "mistake" | "other" | "account_deleted" | "consent_withdrawn" | "ops";
export type RefusalReason = "in_production" | "shipped" | "delivered" | "supplier_refused" | "dispute_open" | "already_cancelled_or_refunded";
export type CancelOutcome =
  | { outcome: "cancelled"; refund: { state: string; amount_minor: number; currency: string } | null }
  | { outcome: "cancel_pending" }
  | { outcome: "refused"; reason: RefusalReason }
  | { outcome: "not_paid" }
  | { outcome: Exclude<UnpaidOutcome, "cancelled" | "not_found"> }
  | { outcome: "not_found" };

export interface CancellationRow {
  id: string;
  order_id: string;
  job_id: string;
  requested_by: RequestedBy;
  reason_code: string | null;
  state: "requested" | "supplier_cancel_pending" | "confirmed" | "refused";
  refusal_reason: string | null;
  idempotency_key: string;
  refund_id: string | null;
  mail_state: string;
  mail_attempts: number;
  created_at: number;
  updated_at: number;
  resolved_at: number | null;
}

interface JobRow { id: string; order_id: string; state: string; supplier_order_id: string | null }

const nowS = () => Math.floor(Date.now() / 1000);
/** The supplier gave no usable answer: the outcome is unknown, never a refusal. */
const noAnswer = (e: unknown) => e instanceof SupplierError || (e instanceof SubmitError && e.code === "supplier_unavailable");
/** A job that is, or can still become, an order at the supplier that has not left it. */
export const JOB_NOT_SHIPPED: ReadonlySet<string> = new Set(["queued", "held", "submitting", "submitted", "in_production", "cancel_requested"]);
const DONE: ReadonlySet<OrderStatus> = new Set(["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"]);
const MAIL_MAX_ATTEMPTS = 5;

const actorKind = (by: RequestedBy): ActorKind => (by === "customer" ? "customer" : by === "ops" ? "ops" : "system");

async function activeJob(db: D1Database, orderId: string): Promise<JobRow | null> {
  return db
    .prepare(`SELECT id, order_id, state, supplier_order_id FROM production_jobs WHERE order_id = ? ORDER BY seq DESC LIMIT 1`)
    .bind(orderId)
    .first<JobRow>();
}
const readJob = (db: D1Database, id: string) => db.prepare(`SELECT id, order_id, state, supplier_order_id FROM production_jobs WHERE id = ?`).bind(id).first<JobRow>();
const readCancellation = (db: D1Database, id: string) => db.prepare(`SELECT * FROM order_cancellations WHERE id = ?`).bind(id).first<CancellationRow>();

export async function openCancellation(db: D1Database, orderId: string): Promise<CancellationRow | null> {
  return db.prepare(`SELECT * FROM order_cancellations WHERE order_id = ? ORDER BY created_at DESC LIMIT 1`).bind(orderId).first<CancellationRow>();
}

async function outcomeFor(env: Env, c: CancellationRow): Promise<CancelOutcome> {
  if (c.state === "requested" || c.state === "supplier_cancel_pending") return { outcome: "cancel_pending" };
  if (c.state === "refused") return { outcome: "refused", reason: (c.refusal_reason ?? "supplier_refused") as RefusalReason };
  const db = env.CONSUMER_DB!;
  const r = await standingRefund(db, c.refund_id);
  const o = await findOrder(db, c.order_id);
  return { outcome: "cancelled", refund: r ? { state: r.state === "failed" ? "refund_failed" : o?.status === "refunded" ? "refunded" : "refund_pending", amount_minor: r.amount_minor, currency: r.currency } : null };
}

function refusalFor(o: OrderRow, job: JobRow | null): RefusalReason | null {
  if (o.status === "disputed") return "dispute_open";
  if (DONE.has(o.status)) return "already_cancelled_or_refunded";
  if (o.status === "delivered" || job?.state === "delivered") return "delivered";
  if (o.status === "shipped" || job?.state === "shipped") return "shipped";
  if (!job || job.state === "cancelled" || job.state === "failed") return "already_cancelled_or_refunded";
  return null;
}

// Moves the order along `path` (each step one allowed transition) with
// `extra` statements guarded on the final state, retrying on a stale version.
async function moveOrder(
  db: D1Database,
  orderId: string,
  to: OrderStatus,
  actor: { kind: ActorKind; ref?: string | null },
  extra: (finalVersion: number) => D1PreparedStatement[],
  detail?: Record<string, string | number | boolean | null>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const o = await findOrder(db, orderId);
    if (!o) return false;
    const now = nowS();
    const path: OrderStatus[] = [];
    // After a lost dispute the order stays disputed (#61): only the cancellation closes.
    if (o.status !== to && o.status !== "disputed") {
      if (to === "cancelled" && o.status !== "cancel_requested") path.push("cancel_requested");
      path.push(to);
    }
    const stmts: D1PreparedStatement[] = [];
    let from = o.status;
    let v = o.version;
    for (const step of path) {
      stmts.push(...transitionStatements(db, { orderId, from, to: step, version: v, actor, detail, now }));
      from = step;
      v++;
    }
    stmts.push(...extra(v));
    const res = await db.batch(stmts);
    if (path.length === 0 || (res[0].meta.changes ?? 0) === 1) return true;
  }
  return false;
}
const orderAt = (db: D1Database, orderId: string, status: OrderStatus, version: number) =>
  ({ sql: `EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = ? AND version = ?)`, args: [orderId, status, version] as unknown[] });

// No cancellation row, refund or mail: nothing was captured.
async function cancelBeforePayment(env: Env, orderId: string, reasonCode: CancelReasonCode | null, now = nowS()): Promise<CancelOutcome> {
  const outcome = await cancelUnpaidOrder(env, orderId, reasonCode, now);
  return outcome === "cancelled" ? { outcome, refund: null } : { outcome };
}

// ── entry point ─────────────────────────────────────────────────────────────
export async function requestCancel(
  env: Env,
  orderId: string,
  requestedBy: RequestedBy,
  idempotencyKey: string,
  reasonCode: CancelReasonCode | null = null,
  now = nowS(),
): Promise<CancelOutcome> {
  const db = env.CONSUMER_DB!;
  const prior = await db.prepare(`SELECT * FROM order_cancellations WHERE idempotency_key = ?`).bind(idempotencyKey).first<CancellationRow>();
  if (prior) return prior.order_id === orderId ? settleCancellation(env, prior.id, now) : { outcome: "not_found" };
  const o = await findOrder(db, orderId);
  if (!o) return { outcome: "not_found" };
  // Only the buyer closes an unpaid order here, and a second press gets the same answer.
  if (requestedBy === "customer" && (o.status === "awaiting_payment" || (o.status === "cancelled" && o.paid_at === null))) return cancelBeforePayment(env, orderId, reasonCode, now);
  if (o.status === "awaiting_payment") return { outcome: "not_paid" };
  if (await hasOpenDispute(db, orderId)) return { outcome: "refused", reason: "dispute_open" };
  const open = await db.prepare(`SELECT * FROM order_cancellations WHERE order_id = ? AND state IN ('requested', 'supplier_cancel_pending')`).bind(orderId).first<CancellationRow>();
  if (open) return settleCancellation(env, open.id, now);
  const job = await activeJob(db, orderId);
  // A free reprint of a print that was sent: cancelling it must not refund the
  // first one. An operator decides that with a refund (#67).
  const sent = (o.delivered_at && "delivered") || (o.shipped_at && "shipped") || null;
  const refusal = refusalFor(o, job) ?? (sent && (requestedBy === "customer" || reasonCode === "account_deleted") ? sent : null);
  if (refusal) return { outcome: "refused", reason: refusal };

  const id = newId("cx");
  try {
    await db
      .prepare(
        `INSERT INTO order_cancellations (id, order_id, job_id, requested_by, reason_code, state, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'requested', ?, ?, ?)`,
      )
      .bind(id, orderId, job!.id, requestedBy, reasonCode, idempotencyKey, now, now)
      .run();
  } catch (e) {
    if (!/UNIQUE/i.test((e as Error).message)) throw e;
    const again = await db.prepare(`SELECT * FROM order_cancellations WHERE idempotency_key = ? OR (order_id = ? AND state IN ('requested', 'supplier_cancel_pending'))`).bind(idempotencyKey, orderId).first<CancellationRow>();
    if (!again) throw e;
    return settleCancellation(env, again.id, now);
  }
  commerceLog("cancel_requested", { order_id: orderId, job_id: job!.id, source: requestedBy }, "info");
  return settleCancellation(env, id, now);
}

// Drives one cancellation as far as it can go now. Safe to call any number
// of times, from the route, the workflow after submit, a supplier refresh
// or the 5-minute cron.
export async function settleCancellation(env: Env, cancellationId: string, now = nowS()): Promise<CancelOutcome> {
  const db = env.CONSUMER_DB!;
  let c = await readCancellation(db, cancellationId);
  if (!c) return { outcome: "not_found" };
  if (c.state === "confirmed") {
    if (!c.refund_id) await refundFor(env, c); // crash after the confirm batch
    await sendCancelledMail(env, c.id, now);
    return outcomeFor(env, (await readCancellation(db, c.id))!);
  }
  if (c.state === "refused") return outcomeFor(env, c);
  // No cancel at the supplier and no refund while the bank decides (#61); the
  // 5-minute pass goes on once the dispute has closed.
  if (await hasOpenDispute(db, c.order_id)) return { outcome: "cancel_pending" };
  let job = (await readJob(db, c.job_id))!;

  if (c.state === "requested") {
    const lost = await adoptLostOrder(env, c.order_id, job.id, now);
    if (lost === "unknown") return { outcome: "cancel_pending" };
    if (lost === "live") job = (await readJob(db, c.job_id))!;
    if (!job.supplier_order_id && (job.state === "queued" || job.state === "held")) {
      // The lock: the mirror of submit's queued -> submitting.
      const lock = await db
        .prepare(`UPDATE production_jobs SET state = 'cancel_requested', updated_at = ? WHERE id = ? AND state IN ('queued', 'held') AND supplier_order_id IS NULL`)
        .bind(now, job.id)
        .run();
      if ((lock.meta.changes ?? 0) === 0) job = (await readJob(db, c.job_id))!;
      else job.state = "cancel_requested";
    }
    if (job.state === "cancel_requested") return confirm(env, c, now);
    if (job.state === "submitting") return { outcome: "cancel_pending" }; // the create is in flight; settled after it
    if (job.state === "cancelled") return confirm(env, c, now);
    if (job.state === "shipped" || job.state === "delivered" || job.state === "failed") return refuse(env, c, job.state === "failed" ? "already_cancelled_or_refunded" : job.state, now);
    if (job.supplier_order_id) return askSupplier(env, c, job, now);
    return { outcome: "cancel_pending" };
  }

  // supplier_cancel_pending: only an observed supplier cancellation confirms.
  if (job.state === "cancelled" || job.state === "cancel_requested") return confirm(env, c, now);
  if (!job.supplier_order_id) return { outcome: "cancel_pending" };
  try {
    const r = await refreshJob(env, job.id, "sweeper");
    if (r.supplier_cancelled) return confirm(env, c, now);
    if (r.stage === "shipped" || r.stage === "delivered") return refuse(env, c, "shipped", now);
  } catch (e) {
    if (!noAnswer(e)) throw e;
    return { outcome: "cancel_pending" };
  }
  // Not cancelled yet: ask again (idempotent at the supplier).
  return askSupplier(env, c, job, now);
}

async function askSupplier(env: Env, c: CancellationRow, job: JobRow, now: number): Promise<CancelOutcome> {
  const db = env.CONSUMER_DB!;
  let accepted: boolean | null = null;
  let reason: string | undefined;
  try {
    const r = await getSupplierClient(env).cancelOrder(job.supplier_order_id!);
    accepted = r.accepted;
    reason = r.reason;
  } catch (e) {
    if (!(e instanceof SupplierError)) throw e;
    commerceLog("supplier_cancel_unknown", { order_id: c.order_id, job_id: job.id, code: e.code });
  }
  if (accepted === false) return refuse(env, c, reason === "shipped" ? "shipped" : reason === "in_production" ? "in_production" : "supplier_refused", now);
  // Accepted or unknown: pending until a re-fetch shows the supplier cancelled.
  if (c.state !== "supplier_cancel_pending") {
    await moveOrder(db, c.order_id, "cancel_requested", { kind: actorKind(c.requested_by), ref: c.id }, () => [
      db.prepare(`UPDATE order_cancellations SET state = 'supplier_cancel_pending', updated_at = ? WHERE id = ? AND state = 'requested'`).bind(now, c.id),
    ]);
    c = (await readCancellation(db, c.id))!;
  }
  if (accepted) {
    try {
      const r = await refreshJob(env, job.id, "sweeper");
      if (r.supplier_cancelled) return confirm(env, c, now);
    } catch (e) {
      if (!noAnswer(e)) throw e;
    }
  }
  return { outcome: "cancel_pending" };
}

async function confirm(env: Env, c: CancellationRow, now: number): Promise<CancelOutcome> {
  const db = env.CONSUMER_DB!;
  const actor = { kind: (c.state === "supplier_cancel_pending" ? "supplier" : actorKind(c.requested_by)) as ActorKind, ref: c.id };
  const o = await findOrder(db, c.order_id);
  const extra = (v: number): D1PreparedStatement[] => {
    const g = orderAt(db, c.order_id, "cancelled", v);
    return [
      db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state NOT IN ('delivered', 'cancelled', 'failed') AND ${g.sql}`).bind(now, c.job_id, ...g.args),
      db
        .prepare(`UPDATE order_cancellations SET state = 'confirmed', resolved_at = ?, updated_at = ?, mail_state = 'pending' WHERE id = ? AND state IN ('requested', 'supplier_cancel_pending') AND ${g.sql}`)
        .bind(now, now, c.id, ...g.args),
    ];
  };
  if (o?.status === "disputed") {
    // The bank returned the money (settleCancellation waits while it decides):
    // the print is stopped and nothing more is refunded or mailed.
    await db.batch([
      db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state NOT IN ('delivered', 'cancelled', 'failed')`).bind(now, c.job_id),
      db.prepare(`UPDATE order_cancellations SET state = 'confirmed', resolved_at = ?, updated_at = ? WHERE id = ? AND state IN ('requested', 'supplier_cancel_pending')`).bind(now, now, c.id),
    ]);
  } else if (o && DONE.has(o.status) && o.status !== "cancelled") {
    // Refunded some other way meanwhile: close the row, nothing more to refund.
    await db.prepare(`UPDATE order_cancellations SET state = 'confirmed', resolved_at = ?, updated_at = ? WHERE id = ? AND state IN ('requested', 'supplier_cancel_pending')`).bind(now, now, c.id).run();
  } else if (!(await moveOrder(db, c.order_id, "cancelled", actor, extra, { cancellation: c.id }))) {
    return { outcome: "cancel_pending" };
  }
  const row = (await readCancellation(db, c.id))!;
  if (row.state !== "confirmed") return { outcome: "cancel_pending" };
  commerceLog("cancel_confirmed", { order_id: c.order_id, job_id: c.job_id, source: c.requested_by }, "info");
  await refundFor(env, row);
  await sendCancelledMail(env, row.id, now);
  return outcomeFor(env, (await readCancellation(db, row.id))!);
}

// The full captured amount less what is already owed (D13); key cancel:{id}.
async function refundFor(env: Env, c: CancellationRow): Promise<void> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, c.order_id);
  if (!o?.payment_intent_id || o.captured_minor <= 0 || o.status === "disputed") return;
  const dedupe = `cancel:${c.id}`;
  const existing = await db.prepare(`SELECT id FROM refunds WHERE dedupe_key = ?`).bind(dedupe).first<{ id: string }>();
  let refundId = existing?.id ?? null;
  if (!refundId) {
    const amount = await refundableMinor(db, o);
    if (amount <= 0) {
      await settleOrder(env, o.id, { kind: "system", ref: c.id }); // returned some other way: on to refunded
      return;
    }
    try {
      refundId = (await requestRefund(env, { orderId: o.id, amountMinor: amount, reason: "cancelled", requestedBy: c.requested_by === "ops" ? "ops" : c.requested_by, dedupeKey: dedupe })).id;
    } catch (e) {
      commerceAlert("cancel_refund_failed", { order_id: o.id, code: (e as { code?: string }).code ?? "error" });
      return; // the 5-minute settle pass retries with the same dedupe key
    }
  }
  await db.prepare(`UPDATE order_cancellations SET refund_id = ? WHERE id = ? AND refund_id IS NULL`).bind(refundId, c.id).run();
}

async function refuse(env: Env, c: CancellationRow, reason: RefusalReason, now: number): Promise<CancelOutcome> {
  const db = env.CONSUMER_DB!;
  await db
    .prepare(`UPDATE order_cancellations SET state = 'refused', refusal_reason = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND state IN ('requested', 'supplier_cancel_pending')`)
    .bind(reason, now, now, c.id)
    .run();
  const o = await findOrder(db, c.order_id);
  if (o?.status === "cancel_requested") {
    // The supplier kept the order: back to production; the workflow refresh moves it on.
    await moveOrder(db, c.order_id, "in_production", { kind: "supplier", ref: c.id }, () => [], { code: `cancel_refused_${reason}` });
  }
  commerceLog("cancel_refused", { order_id: c.order_id, job_id: c.job_id, reason }, "info");
  return outcomeFor(env, (await readCancellation(db, c.id))!);
}

// One order_cancelled mail per order (key cancelled:{order_id}); the
// adapter dedupes on the key, the row caps attempts.
export async function sendCancelledMail(env: Env, cancellationId: string, now = nowS()): Promise<"sent" | "deferred" | "skipped" | "failed"> {
  const db = env.CONSUMER_DB!;
  const send = orderMailer();
  if (!send) return "deferred";
  const lease = await db
    .prepare(`UPDATE order_cancellations SET mail_attempts = mail_attempts + 1, updated_at = ? WHERE id = ? AND mail_state IN ('pending', 'failed') AND mail_attempts < ?`)
    .bind(now, cancellationId, MAIL_MAX_ATTEMPTS)
    .run();
  if ((lease.meta.changes ?? 0) === 0) return "skipped";
  const c = (await readCancellation(db, cancellationId))!;
  const o = (await findOrder(db, c.order_id))!;
  const s = (await findSnapshot(db, c.order_id))!;
  // What is really on its way: a refund that was stopped or failed is not announced.
  const r = await standingRefund(db, c.refund_id);
  const params = orderCancelled.validate({
    order_number: o.public_number,
    refund_minor: r && r.state !== "failed" ? r.amount_minor : 0,
    currency: o.currency,
    status_url: await mintStatusLink(env, o.id, now),
  });
  let ok = false;
  try {
    ok = (await send({ template: "order_cancelled", idempotencyKey: `cancelled:${o.id}`, to: s.contact_email ?? "", params }, env)).ok;
  } catch {
    ok = false;
  }
  await db.prepare(`UPDATE order_cancellations SET mail_state = ?, updated_at = ? WHERE id = ?`).bind(ok ? "sent" : "failed", now, c.id).run();
  return ok ? "sent" : "failed";
}

// 5-minute cron: open cancellations, confirmed ones whose refund or mail
// did not finish. Bounded; each call is idempotent.
export async function settleOpenCancellations(env: Env, now = nowS(), limit = 20): Promise<number> {
  const db = env.CONSUMER_DB;
  if (!db) return 0;
  const rows = await db
    .prepare(
      // Confirmed without a refund: only while one is still owed. A mail: only
      // when it can be sent. Other rows would fill the batch for good.
      `SELECT c.id FROM order_cancellations c JOIN orders o ON o.id = c.order_id
        WHERE c.state IN ('requested', 'supplier_cancel_pending')
           OR (c.state = 'confirmed' AND ((c.refund_id IS NULL AND o.status <> 'disputed' AND o.payment_intent_id IS NOT NULL
                 AND o.captured_minor > (SELECT COALESCE(SUM(r.amount_minor), 0) FROM refunds r WHERE r.payment_intent_id = o.payment_intent_id AND r.state IN ('created', 'pending', 'succeeded')))
               OR (c.refund_id IS NULL AND EXISTS (SELECT 1 FROM refunds r WHERE r.dedupe_key = 'cancel:' || c.id))
               OR (? = 1 AND c.mail_state IN ('pending', 'failed') AND c.mail_attempts < ?)))
        ORDER BY c.updated_at LIMIT ?`,
    )
    .bind(orderMailer() ? 1 : 0, MAIL_MAX_ATTEMPTS, limit)
    .all<{ id: string }>();
  for (const r of rows.results ?? []) {
    // One bad row must not keep the rows behind it from settling.
    try {
      await settleCancellation(env, r.id, now);
    } catch (e) {
      commerceAlert("cancel_settle_failed", { cancellation_id: r.id, code: (e as { code?: string }).code ?? "error" });
    }
  }
  return rows.results?.length ?? 0;
}

// ── POST /v1/orders/:id/cancel ─────────────────────────────────────────────
type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
const REASONS = new Set(["changed_mind", "mistake", "other"]);
const NO_STORE = { "Cache-Control": "no-store" };

export async function cancelOrderHandler(c: Ctx) {
  const env = c.env;
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  const notFound = () => c.json({ error: "not_found" }, 404, NO_STORE);
  if (!/^ord_[0-9a-f]{32}$/.test(id)) return notFound();
  const o = await findOrder(env.CONSUMER_DB!, id);
  if (!o || o.account_id !== consumer.accountId) return notFound();
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `cancel:${consumer.accountId}`, limit: 10, windowSeconds: 60 });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);
  const key = c.req.header("idempotency-key") ?? "";
  if (!KEY_RE.test(key)) return c.json({ error: "idempotency_key_required" }, 400);
  let body: { reason_code?: unknown; unpaid_only?: unknown } = {};
  try {
    const raw = await c.req.text();
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  if (body.reason_code !== undefined && !REASONS.has(String(body.reason_code))) return c.json({ error: "invalid_reason_code" }, 400);
  if (body.unpaid_only !== undefined && typeof body.unpaid_only !== "boolean") return c.json({ error: "invalid_body" }, 400);
  const reason = (body.reason_code as CancelReasonCode) ?? null;
  // `unpaid_only`: checkout replaces an unpaid order. One paid a moment ago must stay.
  const r = body.unpaid_only ? await cancelBeforePayment(env, id, reason) : await requestCancel(env, id, "customer", `cust:${consumer.accountId}:${key}`, reason);
  switch (r.outcome) {
    case "cancelled":
      return c.json({ outcome: "cancelled", refund: r.refund }, 200, NO_STORE);
    case "cancel_pending":
      return c.json({ outcome: "cancel_pending" }, 202, NO_STORE);
    case "refused":
      return c.json({ error: "cancel_refused", reason: r.reason, next: "report_problem" }, 409, NO_STORE);
    case "not_paid":
    case "already_paid":
    case "payment_pending":
      return c.json({ error: r.outcome }, 409, NO_STORE);
    case "provider_unavailable":
      return c.json({ error: "payment_provider_unavailable", order_id: id }, 502, NO_STORE);
    default:
      return notFound();
  }
}

// GET /v1/orders/:id additions: actions and the latest cancellation.
export async function cancelView(env: Env, o: OrderRow): Promise<{ actions: { can_cancel: boolean; cancel_until: number | null }; cancellation: { state: string; refusal_reason: string | null } | null }> {
  const db = env.CONSUMER_DB!;
  const job = await activeJob(db, o.id);
  const f = job ? await db.prepare(`SELECT hold_until FROM job_fulfilment WHERE job_id = ?`).bind(job.id).first<{ hold_until: number }>() : null;
  const cx = await openCancellation(db, o.id);
  const can = !!job && job.state === "queued" && !o.shipped_at && !o.delivered_at && !job.supplier_order_id && !DONE.has(o.status) && o.status !== "disputed" && !(cx && (cx.state === "requested" || cx.state === "supplier_cancel_pending"));
  return {
    actions: { can_cancel: can, cancel_until: can ? (f?.hold_until ?? null) : null },
    cancellation: cx ? { state: cx.state, refusal_reason: cx.refusal_reason } : null,
  };
}
