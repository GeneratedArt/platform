// Refunds (REL-404 #60, REL-410 #61). `refunds` is the ledger: one row per
// refund, one provider call per row with key refund:{row id}. Row states
// move forward only: created -> pending -> succeeded | failed, or
// created -> cancelled when a dispute opens first. A bank can send a refund
// back after it succeeded: succeeded -> failed is the one step after the end. The sum per payment
// never exceeds what it captured (trigger refunds_sum_guard plus the
// guarded INSERT here); no refund while a dispute is open (trigger
// refunds_block_on_dispute plus the check here). Events are applied after
// a re-fetch, so delivery order does not matter.
//
// Lives under src/orders/ (the #61 spec says src/payments/refunds.ts): it
// is order logic over the payment seam, next to claim.ts which calls it.

import { revokeStatement } from "../certificates/issue";
import type { Env } from "../types";
import { getPaymentClient } from "../payments";
import { PaymentError, type PaymentClient, type ProviderRefund } from "../payments/types";
import { findOrder, newId, type RefundRow, type OrderRow } from "../db/orders";
import { orderEventStatements, transitionStatements, type ActorKind, type OrderStatus } from "./state";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { emit } from "../analytics/emit";

export type RefundReason = RefundRow["reason"];
export type RefundErrorCode = "dispute_open" | "refund_exceeds_captured" | "nothing_captured" | "order_not_found" | "invalid_amount";

export class RefundError extends Error {
  constructor(readonly code: RefundErrorCode) {
    super(code);
    this.name = "RefundError";
  }
}

const log = commerceLog;
const alert = commerceAlert;
// One alert and one `order_issue` datapoint (type only, no id) per failed row.
function refundFailed(env: Env, orderId: string, refundId: string, code: string | null | undefined): void {
  alert("refund_failed", { order_id: orderId, refund_id: refundId, code: code ?? "failed" });
  emit(env, "order_issue", { type: "refund_failed" });
}
const nowS = () => Math.floor(Date.now() / 1000);

export const refundsEnabled = (env: Env) => env.REFUNDS_ENABLED !== "0";

type RowState = RefundRow["state"];
const NEXT: Record<RowState, readonly RowState[]> = { created: ["pending", "succeeded", "failed"], pending: ["succeeded", "failed"], succeeded: ["failed"], failed: [], cancelled: [] };
export function rowStateFor(p: ProviderRefund["status"]): RowState {
  return p === "succeeded" ? "succeeded" : p === "failed" || p === "canceled" ? "failed" : "pending";
}

async function openDispute(db: D1Database, orderId: string): Promise<boolean> {
  const r = await db.prepare(`SELECT 1 AS x FROM disputes WHERE order_id = ? AND closed_at IS NULL LIMIT 1`).bind(orderId).first<{ x: number }>();
  return !!r;
}

function mapTriggerError(e: unknown): RefundError | null {
  const m = (e as Error)?.message ?? "";
  if (m.includes("dispute_open")) return new RefundError("dispute_open");
  if (m.includes("refund_exceeds_captured")) return new RefundError("refund_exceeds_captured");
  return null;
}

export interface RefundRequestInput {
  orderId: string;
  paymentIntentId?: string;
  amountMinor: number;
  reason: RefundReason;
  requestedBy: string; // "system", "ops:{id}", "customer"
  dedupeKey?: string | null;
  /** The one line this refund is for (#89). At most one stands per line. */
  orderLineId?: string | null;
  // #76: statements committed in the same D1 batch as the refund row (an
  // audit row). They must guard themselves on the refund row existing.
  withStatements?: (refundId: string, now: number) => D1PreparedStatement[];
}

/** The refund that stands for a line: made or under way. */
export async function lineRefund(db: D1Database, orderLineId: string): Promise<RefundRow | null> {
  return db.prepare(`SELECT * FROM refunds WHERE order_line_id = ? AND state IN ('created', 'pending', 'succeeded')`).bind(orderLineId).first<RefundRow>();
}

// Every caller goes through here: #60 (unfulfillable, duplicate payment),
// #66 (cancel, supplier failure), #67 (time limit), #76 (operator). Throws
// before any provider call when the refund is not allowed.
export async function requestRefund(env: Env, input: RefundRequestInput): Promise<RefundRow> {
  const db = env.CONSUMER_DB!;
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new RefundError("invalid_amount");
  if (input.dedupeKey) {
    const prior = await db.prepare(`SELECT * FROM refunds WHERE dedupe_key = ?`).bind(input.dedupeKey).first<RefundRow>();
    if (prior) return prior;
  }
  const order = await findOrder(db, input.orderId);
  if (!order) throw new RefundError("order_not_found");
  const pi = input.paymentIntentId ?? order.payment_intent_id;
  let captured = 0;
  if (pi && pi === order.payment_intent_id) captured = order.captured_minor;
  else if (pi) {
    const r = await db.prepare(`SELECT payment_captured_minor c FROM refunds WHERE payment_intent_id = ? AND order_id = ? LIMIT 1`).bind(pi, order.id).first<{ c: number }>();
    captured = r?.c ?? 0;
  }
  if (!pi || captured <= 0) throw new RefundError("nothing_captured");
  if (await openDispute(db, order.id)) throw new RefundError("dispute_open");

  const id = newId("rf");
  const now = nowS();
  let changes = 0;
  try {
    const ins = db
      .prepare(
        `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, dedupe_key, requested_by, order_line_id, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?, ?
          WHERE ? + (SELECT COALESCE(SUM(amount_minor), 0) FROM refunds WHERE payment_intent_id = ? AND state IN ('created', 'pending', 'succeeded')) <= ?
            AND NOT EXISTS (SELECT 1 FROM disputes WHERE order_id = ? AND closed_at IS NULL)`,
      )
      .bind(id, order.id, pi, captured, input.amountMinor, order.currency, input.reason, `refund:${id}`, input.dedupeKey ?? null, input.requestedBy, input.orderLineId ?? null, now, now, input.amountMinor, pi, captured, order.id);
    const extra = input.withStatements?.(id, now) ?? [];
    const r = extra.length ? (await db.batch([ins, ...extra]))[0] : await ins.run();
    changes = r.meta.changes ?? 0;
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message) && input.orderLineId) {
      const prior = await lineRefund(db, input.orderLineId);
      if (prior) return prior;
    }
    if (/UNIQUE/i.test((e as Error).message) && input.dedupeKey) {
      const prior = await db.prepare(`SELECT * FROM refunds WHERE dedupe_key = ?`).bind(input.dedupeKey).first<RefundRow>();
      if (prior) return prior;
    }
    throw mapTriggerError(e) ?? e;
  }
  if (changes === 0) throw new RefundError((await openDispute(db, order.id)) ? "dispute_open" : "refund_exceeds_captured");
  log("refund_requested", { order_id: order.id, refund_id: id, reason: input.reason });
  await executeRefund(env, db, id);
  return (await db.prepare(`SELECT * FROM refunds WHERE id = ?`).bind(id).first<RefundRow>())!;
}

/** Refunds at the provider that this ledger has no row for. */
async function unrecorded(db: D1Database, listed: ProviderRefund[]): Promise<ProviderRefund[]> {
  const out: ProviderRefund[] = [];
  for (const r of listed) {
    if (rowStateFor(r.status) === "failed") continue;
    const known = await db
      .prepare(`SELECT 1 AS x FROM refunds WHERE provider_refund_id = ? OR (id = ? AND state <> 'cancelled' AND NOT (state = 'failed' AND provider_refund_id IS NULL))`)
      .bind(r.id, r.metadata?.refund_id ?? "")
      .first();
    if (!known) out.push(r);
  }
  return out;
}
async function importRefunds(env: Env, pi: string, refunds: ProviderRefund[], opts: { settle?: boolean } = {}): Promise<void> {
  for (const r of refunds) await applyRefundEvent(env, { ...r, paymentIntentId: r.paymentIntentId ?? pi }, opts);
}

/**
 * Before a print is ordered: is all of the order's payment returned, or on its
 * way back? Refunds the provider made and we do not know are recorded first,
 * and the provider's own total counts even when our rows cannot hold it.
 * Throws PaymentError when it cannot be asked; the caller tries again rather
 * than print something already refunded.
 */
export async function fullyRefunded(env: Env, o: { payment_intent_id: string | null; captured_minor: number }, client?: PaymentClient): Promise<boolean> {
  if (!o.payment_intent_id || o.captured_minor <= 0) return false;
  const db = env.CONSUMER_DB!;
  const listed = await (client ?? getPaymentClient(env)).listRefunds(o.payment_intent_id);
  await importRefunds(env, o.payment_intent_id, await unrecorded(db, listed));
  const returned = listed.reduce((n, r) => n + (rowStateFor(r.status) === "failed" ? 0 : r.amountMinor), 0);
  return returned >= o.captured_minor || (await refundableMinor(db, o)) <= 0;
}

// An operator may have made a waiting refund by hand in the dashboard. One
// recorded after this row was written stops it: the same money is not sent
// twice on a guess.
async function returnedSince(db: D1Database, row: RefundRow): Promise<boolean> {
  return !!(await db
    .prepare(
      `SELECT 1 AS x FROM refunds x JOIN refunds r ON r.id = ? WHERE x.payment_intent_id = r.payment_intent_id AND x.id <> r.id
          AND x.requested_by = 'provider_dashboard' AND x.state IN ('pending', 'succeeded')
          AND (x.created_at > r.created_at OR (x.created_at = r.created_at AND x.rowid > r.rowid)) LIMIT 1`,
    )
    .bind(row.id)
    .first());
}

/** Whether this row, with the others under way, returns everything captured. */
const returnsAll = async (db: D1Database, row: RefundRow) => (await refundableMinor(db, { payment_intent_id: row.payment_intent_id, captured_minor: row.payment_captured_minor })) <= 0;

// An automatic refund of everything that was stopped because the provider had
// already returned a part: the rest is still owed. What an operator asked for
// is left to the operator.
async function refundRest(env: Env, row: RefundRow): Promise<void> {
  if (row.reason === "ops") return;
  const left = await refundableMinor(env.CONSUMER_DB!, { payment_intent_id: row.payment_intent_id, captured_minor: row.payment_captured_minor });
  if (left <= 0) return;
  try {
    await requestRefund(env, { orderId: row.order_id, paymentIntentId: row.payment_intent_id, amountMinor: left, reason: row.reason, requestedBy: row.requested_by, dedupeKey: `rest:${row.id}` });
  } catch (e) {
    if (!(e instanceof RefundError)) throw e;
    alert("refund_create_failed", { order_id: row.order_id, refund_id: row.id, code: e.code });
  }
}

/** The refund that stands for this one: itself, or the one for the rest that replaced it. */
export async function standingRefund(db: D1Database, id: string | null): Promise<RefundRow | null> {
  let r = id ? await db.prepare(`SELECT * FROM refunds WHERE id = ?`).bind(id).first<RefundRow>() : null;
  while (r?.state === "failed") {
    const next: RefundRow | null = await db.prepare(`SELECT * FROM refunds WHERE dedupe_key = ?`).bind(`rest:${r.id}`).first<RefundRow>();
    if (!next) break;
    r = next;
  }
  return r;
}

// The provider returned money that our rows have no room for, because refunds
// that never left are still waiting. Those can no longer be paid as written:
// close them. Returns the closed ones, and whether each returned everything.
async function stopWaiting(env: Env, pi: string): Promise<Array<{ row: RefundRow; all: boolean }>> {
  const db = env.CONSUMER_DB!;
  const rows = (await db.prepare(`SELECT * FROM refunds WHERE payment_intent_id = ? AND state = 'created'`).bind(pi).all<RefundRow>()).results ?? [];
  if (!rows.length) return [];
  let sent: Set<string | undefined>;
  try {
    sent = new Set((await getPaymentClient(env).listRefunds(pi)).map((r) => r.metadata?.refund_id));
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    return [];
  }
  const all = await returnsAll(db, rows[0]);
  const out: Array<{ row: RefundRow; all: boolean }> = [];
  for (const row of rows) {
    if (sent.has(row.id)) continue;
    const u = await db.prepare(`UPDATE refunds SET state = 'failed', failure_code = 'provider_refunded_first', updated_at = ? WHERE id = ? AND state = 'created'`).bind(nowS(), row.id).run();
    if ((u.meta.changes ?? 0) !== 1) continue;
    refundFailed(env, row.order_id, row.id, "provider_refunded_first");
    out.push({ row, all });
  }
  return out;
}

export type ExecuteResult = "pending" | "succeeded" | "failed" | "skipped" | "provider_error" | "deferred";

// One provider refund per row, key refund:{row id}; after an unknown outcome
// the same key is reused. The provider's own list is read first, so a row
// past the provider's key retention is matched by metadata refund_id.
export async function executeRefund(env: Env, db: D1Database, refundId: string): Promise<ExecuteResult> {
  const row = await db.prepare(`SELECT * FROM refunds WHERE id = ?`).bind(refundId).first<RefundRow>();
  if (!row || row.state !== "created") return "skipped";
  if (!refundsEnabled(env)) {
    alert("refund_deferred", { order_id: row.order_id, refund_id: row.id });
    return "deferred";
  }
  // No refund while a dispute is open. Only a second payment's row can be
  // here (the disputed payment's rows were cancelled); the sweeper retries it.
  if (await openDispute(db, row.order_id)) return "deferred";
  const client = getPaymentClient(env);
  let refund: ProviderRefund | undefined;
  // Closes this row without a provider call that moved money.
  const refuse = async (code: string): Promise<ExecuteResult> => {
    const u = await db.prepare(`UPDATE refunds SET state = 'failed', failure_code = ?, updated_at = ? WHERE id = ? AND state = 'created'`).bind(code, nowS(), row.id).run();
    if ((u.meta.changes ?? 0) === 1) refundFailed(env, row.order_id, row.id, code);
    return "failed";
  };
  try {
    // Ask the provider first. It finds this row's own refund after a lost
    // answer, and refunds this database has no row for: made in the
    // dashboard, or written and then lost in a restore (#80). Those are
    // imported and this row stops, so nothing is paid back twice; an
    // operator (or a later automatic pass) asks again for what is still owed.
    const listed = await client.listRefunds(row.payment_intent_id);
    refund = listed.find((r) => r.metadata?.refund_id === row.id);
    if (!refund) {
      const unknown = await unrecorded(db, listed);
      if (unknown.length || (await returnedSince(db, row))) {
        const all = await returnsAll(db, row);
        const res = await refuse(unknown.length ? "unrecorded_provider_refund" : "provider_refunded_first");
        await importRefunds(env, row.payment_intent_id, unknown, { settle: false });
        if (all) await refundRest(env, row);
        await settleOrder(env, row.order_id, { kind: "system", ref: row.id });
        return res;
      }
    }
    refund ??= await client.createRefund({
      idempotencyKey: row.idempotency_key,
      paymentIntentId: row.payment_intent_id,
      amountMinor: row.amount_minor,
      reason: row.reason === "duplicate_payment" ? "duplicate" : null,
      metadata: { order_id: row.order_id, refund_id: row.id },
    });
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    if (e.code === "invalid_request") {
      // The provider refuses this refund for good: a retry with the same key
      // gets the same answer, so close the row and let an operator decide.
      const res = await refuse("provider_refused");
      await settleOrder(env, row.order_id, { kind: "system", ref: row.id });
      alert("refund_create_failed", { order_id: row.order_id, refund_id: row.id, code: e.code });
      return res;
    }
    // Left in `created`: a retry (sweeper #64) reuses the same key.
    alert("refund_create_failed", { order_id: row.order_id, refund_id: row.id, code: e.code });
    return "provider_error";
  }
  const state = rowStateFor(refund.status);
  const now = nowS();
  const upd = await db
    .prepare(`UPDATE refunds SET state = ?, provider_refund_id = ?, failure_code = ?, updated_at = ? WHERE id = ? AND state = 'created'`)
    .bind(state, refund.id, state === "failed" ? refund.failureReason ?? "failed" : null, now, row.id)
    .run();
  // A webhook may have recorded the failure first; it then did the reporting.
  if (state === "failed" && (upd.meta.changes ?? 0) === 1) refundFailed(env, row.order_id, row.id, refund.failureReason);
  // Closed by someone else while the provider was paying: the money moved, so it counts.
  if ((upd.meta.changes ?? 0) === 0) await applyRefundEvent(env, { ...refund, paymentIntentId: refund.paymentIntentId ?? row.payment_intent_id }, { settle: false });
  await settleOrder(env, row.order_id, { kind: "system", ref: row.id });
  return state as ExecuteResult;
}

/** Captured on the order's payment, less every refund that is made or under way. */
export async function refundableMinor(db: D1Database, o: { payment_intent_id: string | null; captured_minor: number }): Promise<number> {
  const r = await db
    .prepare(`SELECT COALESCE(SUM(amount_minor), 0) AS s FROM refunds WHERE payment_intent_id = ? AND state IN ('created', 'pending', 'succeeded')`)
    .bind(o.payment_intent_id)
    .first<{ s: number }>();
  return o.captured_minor - (r?.s ?? 0);
}

export type ApplyResult = "applied" | "noop" | "inserted" | "mismatch" | "unknown_payment";


// A refund event, after re-fetching the refund from the provider.
export async function applyRefundEvent(env: Env, refund: ProviderRefund, opts: { settle?: boolean } = {}): Promise<{ result: ApplyResult | "deferred"; orderId: string | null }> {
  const db = env.CONSUMER_DB!;
  const now = nowS();
  const state = rowStateFor(refund.status);
  let row = await db.prepare(`SELECT * FROM refunds WHERE provider_refund_id = ?`).bind(refund.id).first<RefundRow>();
  if (!row && refund.metadata?.refund_id) {
    row = await db.prepare(`SELECT * FROM refunds WHERE id = ? AND (provider_refund_id IS NULL OR provider_refund_id = ?)`).bind(refund.metadata.refund_id, refund.id).first<RefundRow>();
  }

  // Closed before it reached the provider, we thought (a dispute opened, or
  // the row was stopped, while the answer was lost), yet the money moved: it
  // counts, as a new row.
  if (row && state !== "failed" && (row.state === "cancelled" || (row.state === "failed" && !row.provider_refund_id))) row = null;

  if (!row) {
    // Made in the provider dashboard: record it when the ledger allows.
    const paid = refund.paymentIntentId ? await orderForPayment(db, refund.paymentIntentId) : null;
    const order = paid?.order ?? null;
    if (!order) {
      alert("refund_unknown_payment", { refund_id: refund.id });
      return { result: "unknown_payment", orderId: null };
    }
    const id = newId("rf");
    try {
      await db
        .prepare(
          `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, provider_refund_id, idempotency_key, requested_by, failure_code, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'ops', ?, ?, ?, 'provider_dashboard', ?, ?, ?)`,
        )
        .bind(id, order.id, refund.paymentIntentId, paid!.capturedMinor, refund.amountMinor, order.currency, state, refund.id, `refund:${id}`, state === "failed" ? refund.failureReason ?? "failed" : null, now, now)
        .run();
    } catch (e) {
      if (/UNIQUE/i.test((e as Error).message)) return applyRefundEvent(env, refund, opts); // a concurrent delivery inserted it
      const code = mapTriggerError(e)?.code ?? "insert_failed";
      // Not recordable while the dispute is open: replayed after it closes.
      if (code === "dispute_open") return { result: "deferred", orderId: order.id };
      if (code === "refund_exceeds_captured") {
        const stopped = await stopWaiting(env, refund.paymentIntentId!);
        if (stopped.length) {
          const r = await applyRefundEvent(env, refund, { settle: false });
          for (const s of stopped) if (s.all) await refundRest(env, s.row);
          if (opts.settle !== false) await settleOrder(env, order.id, { kind: "payment_webhook", ref: refund.id });
          return r;
        }
      }
      const o = (await findOrder(db, order.id))!;
      await db.batch(orderEventStatements(db, { orderId: o.id, version: o.version, kind: "note", actor: { kind: "payment_webhook", ref: refund.id }, detail: { code: "refund_ledger_mismatch", cause: code }, now }));
      alert("refund_ledger_mismatch", { order_id: o.id, refund_id: refund.id, code });
      return { result: "mismatch", orderId: o.id };
    }
    alert("refund_outside_ledger", { order_id: order.id, refund_id: id });
    if (opts.settle !== false) await settleOrder(env, order.id, { kind: "payment_webhook", ref: id });
    return { result: "inserted", orderId: order.id };
  }

  let result: ApplyResult = "noop";
  if (row.state === "succeeded" && state === "failed") {
    if (await reverseRefund(env, row, refund.failureReason ?? "failed")) result = "applied";
  } else if (NEXT[row.state].includes(state)) {
    const r = await db
      .prepare(`UPDATE refunds SET state = ?, provider_refund_id = COALESCE(provider_refund_id, ?), failure_code = ?, updated_at = ? WHERE id = ? AND state = ?`)
      .bind(state, refund.id, state === "failed" ? refund.failureReason ?? "failed" : null, now, row.id, row.state)
      .run();
    if ((r.meta.changes ?? 0) === 1) {
      result = "applied";
      log("refund_state", { order_id: row.order_id, refund_id: row.id, state });
      if (state === "failed") refundFailed(env, row.order_id, row.id, refund.failureReason);
    }
  }
  if (opts.settle !== false) await settleOrder(env, row.order_id, { kind: "payment_webhook", ref: row.id });
  return { result, orderId: row.order_id };
}

// The bank sent a finished refund back. The buyer does not have the money, so
// the amount is owed again. An order that was closed as refunded goes back to
// refund_failed, with the row in one batch, for an operator to pay another way.
async function reverseRefund(env: Env, row: RefundRow, code: string): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  for (let attempt = 0; attempt < 4; attempt++) {
    const o = (await findOrder(db, row.order_id))!;
    const now = nowS();
    const actor = { kind: "payment_webhook" as const, ref: row.id };
    const detail = { code: "refund_returned" };
    const set = { refunded_minor: Math.max(0, o.refunded_minor - row.amount_minor) };
    const own = row.payment_intent_id === o.payment_intent_id;
    const reopens = own && o.status === "refunded";
    const stmts = reopens
      ? transitionStatements(db, { orderId: o.id, from: "refunded", to: "refund_failed", version: o.version, actor, detail, now, set })
      : orderEventStatements(db, { orderId: o.id, version: o.version, kind: "refund_state", actor, detail, now, set: { ...set, ...(own && o.status === "disputed" && o.resume_status === "refunded" ? { resume_status: "needs_attention" } : {}) } });
    try {
      const res = await db.batch([
        ...stmts,
        db
          .prepare(`UPDATE refunds SET state = 'failed', failure_code = ?, updated_at = ? WHERE id = ? AND state = 'succeeded' AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ?)`)
          .bind(code, now, row.id, o.id, o.version + 1),
      ]);
      if ((res[0].meta.changes ?? 0) === 0) {
        const s = await db.prepare(`SELECT state FROM refunds WHERE id = ?`).bind(row.id).first<{ state: string }>();
        if (s?.state !== "succeeded") return false; // another delivery did it
        continue;
      }
    } catch (e) {
      if (!/UNIQUE/i.test((e as Error).message)) throw e;
      const s = await db.prepare(`SELECT state FROM refunds WHERE id = ?`).bind(row.id).first<{ state: string }>();
      if (s?.state !== "succeeded") return false;
      continue;
    }
    log("refund_state", { order_id: o.id, refund_id: row.id, state: "failed" });
    refundFailed(env, o.id, row.id, code);
    if (reopens) alert("order_refund_failed", { order_id: o.id });
    return true;
  }
  throw new Error("refund_apply_contended");
}

const OWES_REFUND: ReadonlySet<OrderStatus> = new Set(["paid_unfulfillable", "cancelled", "needs_attention", "refund_failed"]);

// Moves the order to match its ledger, idempotently:
//   owes a refund (incl. refund_failed retried) + full amount requested -> refund_pending
//   refund_pending + succeeded sum = captured      -> refunded
//   refund_pending + a failed row leaves it short  -> refund_failed
// and keeps orders.refunded_minor = sum of succeeded rows.
export async function settleOrder(env: Env, orderId: string, actor: { kind: ActorKind; ref?: string | null }): Promise<OrderStatus | null> {
  const db = env.CONSUMER_DB!;
  for (let attempt = 0; attempt < 4; attempt++) {
    const o = await findOrder(db, orderId);
    if (!o) return null;
    const sums = await db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN state = 'succeeded' THEN amount_minor END), 0) AS refunded_all,
           COALESCE(SUM(CASE WHEN payment_intent_id = ? AND state IN ('created', 'pending', 'succeeded') THEN amount_minor END), 0) AS owed,
           COALESCE(SUM(CASE WHEN payment_intent_id = ? AND state = 'succeeded' THEN amount_minor END), 0) AS done,
           COALESCE(SUM(CASE WHEN payment_intent_id = ? AND state = 'failed' THEN 1 END), 0) AS failed
         FROM refunds WHERE order_id = ?`,
      )
      .bind(o.payment_intent_id, o.payment_intent_id, o.payment_intent_id, orderId)
      .first<{ refunded_all: number; owed: number; done: number; failed: number }>();
    const s = sums!;
    const now = nowS();
    const set = { refunded_minor: s.refunded_all };
    let to: OrderStatus | null = null;
    let kind = actor;
    if (o.captured_minor > 0 && OWES_REFUND.has(o.status) && s.owed >= o.captured_minor) {
      to = "refund_pending";
      kind = { kind: "system", ref: actor.ref };
    } else if (o.status === "refund_pending" && o.captured_minor > 0 && s.done >= o.captured_minor) to = "refunded";
    else if (o.status === "refund_pending" && s.failed > 0 && s.owed < o.captured_minor) to = "refund_failed";

    let stmts: D1PreparedStatement[];
    if (to) stmts = transitionStatements(db, { orderId, from: o.status, to, version: o.version, actor: kind, detail: { refunded_minor: s.refunded_all }, now, set });
    else if (o.refunded_minor !== s.refunded_all) stmts = orderEventStatements(db, { orderId, version: o.version, kind: "refund_state", actor, detail: { refunded_minor: s.refunded_all }, now, set });
    else return o.status;
    // REL-508 (#86): fully refunded after shipment → the certificate is
    // revoked in the same batch (no row exists before shipment).
    if (o.captured_minor > 0 && s.done >= o.captured_minor) stmts = [...stmts, revokeStatement(db, orderId, now, "full_refund")];
    try {
      const [u] = await db.batch(stmts);
      if ((u.meta.changes ?? 0) === 0) continue; // stale version: re-read
      if (to === "refund_failed") alert("order_refund_failed", { order_id: orderId });
      if (!to) return o.status;
    } catch (e) {
      if (!/UNIQUE/i.test((e as Error).message)) throw e;
    }
  }
  return (await findOrder(db, orderId))?.status ?? null;
}

/** The order a payment belongs to: its own payment, or a second one we refund. */
export async function orderForPayment(db: D1Database, pi: string): Promise<{ order: OrderRow; capturedMinor: number; surplus: boolean } | null> {
  const order = await db.prepare(`SELECT * FROM orders WHERE payment_intent_id = ?`).bind(pi).first<OrderRow>();
  if (order) return { order, capturedMinor: order.captured_minor, surplus: false };
  const r = await db.prepare(`SELECT order_id, payment_captured_minor c FROM refunds WHERE payment_intent_id = ? LIMIT 1`).bind(pi).first<{ order_id: string; c: number }>();
  return r ? { order: (await findOrder(db, r.order_id))!, capturedMinor: r.c, surplus: true } : null;
}
