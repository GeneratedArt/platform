// fulfilCheckout (REL-404 #60): the paid claim. Called from the payment
// webhook, the return-page refresh, the resume route and the sweeper (#64)
// with a session the caller has just re-fetched from the provider; the
// event body is never trusted for amounts.
//
// Result: one paid order, or one refund, never neither and never both.
//   claimed                  this call moved the order to paid
//   duplicate                already paid by this payment intent
//   not_paid                 the session is not complete and paid
//   unfulfillable            paid, but a guard failed: paid_unfulfillable + full refund
//   surplus_refunded         a second payment: order unchanged, surplus refunded
//   surplus_held             the same, but a dispute is open: noted on the order,
//                            refunded by the sweeper once the dispute closes
//   ignored_unknown_session  no attempt matches, or the mode is wrong

import type { Env } from "../types";
import type { CheckoutSession } from "../payments/types";
import { isProduction } from "../suppliers";
import { findOrder, findSnapshot, jobIdFor, newId, type CheckoutAttemptRow, type OrderRow, type RefundRow } from "../db/orders";
import { orderEventStatements, transitionStatements } from "./state";
import { executeRefund } from "./refunds";
import type { ShipTo } from "../quotes/address";
import { commerceAlert } from "../lib/commerceLog";
import { paymentResult } from "./telemetry";

export type ClaimOutcome = "claimed" | "duplicate" | "not_paid" | "unfulfillable" | "surplus_refunded" | "surplus_held" | "ignored_unknown_session";
export type ClaimSource = "webhook" | "return_refresh" | "resume" | "sweeper";

const alert = commerceAlert;

// Sample pieces and masters that are not ready (or whose bytes changed)
// cannot be claimed, checked inside the same UPDATE.
const CLAIM_GUARD = `NOT EXISTS (SELECT 1 FROM pieces pc WHERE pc.id = orders.piece_id AND pc.is_sample = 1)
  AND EXISTS (SELECT 1 FROM order_snapshots s JOIN master_renders m ON m.id = s.master_id
               WHERE s.order_id = orders.id AND m.state = 'ready' AND m.sha256 = s.master_sha256)
  AND NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = orders.id
               AND (EXISTS (SELECT 1 FROM pieces pc WHERE pc.id = l.piece_id AND pc.is_sample = 1)
                    OR NOT EXISTS (SELECT 1 FROM master_renders m WHERE m.id = l.master_id AND m.state = 'ready' AND m.sha256 = l.master_sha256)))`;

const norm = (v: string | null | undefined) => (v ?? "").normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

export function addressMismatch(snapshot: ShipTo, collected: CheckoutSession["shippingAddress"]): boolean {
  if (!collected) return false;
  return (
    norm(snapshot.line1) !== norm(collected.line1) ||
    norm(snapshot.line2) !== norm(collected.line2) ||
    norm(snapshot.city) !== norm(collected.city) ||
    norm(snapshot.postal_code).replace(/ /g, "") !== norm(collected.postal_code).replace(/ /g, "") ||
    norm(snapshot.country) !== norm(collected.country)
  );
}

async function findAttempt(db: D1Database, s: CheckoutSession): Promise<CheckoutAttemptRow | null> {
  const bySession = await db.prepare(`SELECT * FROM checkout_attempts WHERE session_id = ?`).bind(s.id).first<CheckoutAttemptRow>();
  if (bySession) return bySession;
  // Create outcome was unknown: the attempt is still `creating` with no session id.
  const orderId = s.metadata?.order_id ?? s.clientReferenceId;
  const n = Number(s.metadata?.attempt_no);
  if (!orderId || !Number.isInteger(n)) return null;
  return db
    .prepare(`SELECT * FROM checkout_attempts WHERE order_id = ? AND attempt_no = ? AND session_id IS NULL`)
    .bind(orderId, n)
    .first<CheckoutAttemptRow>();
}

async function refundFor(db: D1Database, pi: string): Promise<RefundRow | null> {
  return db.prepare(`SELECT * FROM refunds WHERE dedupe_key = ?`).bind(`auto:${pi}`).first<RefundRow>();
}

// One `surplus_held` event per payment. The sweeper finds it there.
async function holdSurplus(db: D1Database, orderId: string, pi: string, sessionId: string, now: number): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const seen = await db
      .prepare(`SELECT 1 AS x FROM order_events WHERE order_id = ? AND kind = 'payment_event' AND json_extract(detail_json, '$.code') = 'surplus_held' AND actor_ref = ? LIMIT 1`)
      .bind(orderId, pi)
      .first();
    if (seen) return;
    const o = (await findOrder(db, orderId))!;
    try {
      const [u] = await db.batch(orderEventStatements(db, { orderId, version: o.version, kind: "payment_event", actor: { kind: "system", ref: pi }, detail: { code: "surplus_held", session_id: sessionId }, now }));
      if ((u.meta.changes ?? 0) === 1) return alert("payment_surplus_held", { order_id: orderId, reason: "dispute_open" });
    } catch (e) {
      if (!/UNIQUE/i.test((e as Error).message)) throw e;
    }
  }
  throw new Error("surplus_hold_contended");
}

export async function fulfilCheckout(env: Env, db: D1Database, session: CheckoutSession, source: ClaimSource, tries = 0): Promise<{ outcome: ClaimOutcome; orderId: string | null }> {
  const pi = session.paymentIntentId;
  if (session.status !== "complete" || session.paymentStatus !== "paid" || !pi) {
    if (session.status === "complete") alert("payment_unpaid_complete", { session_ref: session.clientReferenceId, source });
    return { outcome: "not_paid", orderId: session.clientReferenceId };
  }
  if (session.livemode !== isProduction(env)) {
    alert("payment_mode_mismatch", { source });
    return { outcome: "ignored_unknown_session", orderId: null };
  }
  const attempt = await findAttempt(db, session);
  if (!attempt) {
    alert("payment_unknown_session", { source });
    return { outcome: "ignored_unknown_session", orderId: null };
  }
  let order = (await findOrder(db, attempt.order_id))!;
  const snap = (await findSnapshot(db, order.id))!;
  const amount = session.amountTotalMinor ?? 0;
  const now = Math.floor(Date.now() / 1000);
  // Another write moved the order version between our read and our batch (a
  // second tab opening its session, say): start again from a fresh read. The
  // payment is not at fault, so it is never refunded for this.
  const again = () => {
    if (tries >= 4) throw new Error("claim_contended"); // the provider delivers again
    return fulfilCheckout(env, db, session, source, tries + 1);
  };

  if (order.payment_intent_id === pi) return { outcome: "duplicate", orderId: order.id };
  const prior = await refundFor(db, pi);
  if (prior) {
    if (prior.state === "created") await executeRefund(env, db, prior.id);
    return { outcome: prior.reason === "unfulfillable" ? "unfulfillable" : "surplus_refunded", orderId: order.id };
  }

  const currentAttempt = session.metadata?.attempt_no === String(order.current_attempt_no) && attempt.attempt_no === order.current_attempt_no;
  const matches =
    session.clientReferenceId === order.id &&
    currentAttempt &&
    (session.currency ?? "").toUpperCase() === snap.currency &&
    amount === snap.total_minor;

  if (matches && order.status === "awaiting_payment") {
    const v = order.version;
    const paidNow = `EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'paid' AND version = ? AND payment_intent_id = ?)`;
    const paidArgs = [order.id, v + 1, pi];
    const ship = JSON.parse(snap.ship_to_json) as ShipTo;
    const mismatch = addressMismatch(ship, session.shippingAddress);
    try {
      const res = await db.batch([
        ...transitionStatements(db, {
          orderId: order.id,
          from: "awaiting_payment",
          to: "paid",
          version: v,
          actor: { kind: source === "webhook" ? "payment_webhook" : source === "sweeper" ? "sweeper" : "customer", ref: attempt.id },
          detail: { attempt_no: attempt.attempt_no, source },
          now,
          set: { payment_intent_id: pi, captured_minor: amount },
          guard: { sql: CLAIM_GUARD, args: [] },
        }),
        db
          .prepare(
            `UPDATE order_snapshots SET sealed_at = ?, checkout_session_id = ?, payment_intent_id = ?, amount_paid_minor = ?, tax_included_minor = ?
              WHERE order_id = ? AND sealed_at IS NULL AND ${paidNow}`,
          )
          .bind(now, session.id, pi, amount, session.amountTaxMinor, order.id, ...paidArgs),
        db
          .prepare(`UPDATE checkout_attempts SET status = 'complete', session_id = COALESCE(session_id, ?), closed_at = ? WHERE id = ? AND ${paidNow}`)
          .bind(session.id, now, attempt.id, ...paidArgs),
        db
          .prepare(
            `INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at)
             SELECT ?, ?, 1, 'original', 'queued', ?, 'claim', ?, ? WHERE ${paidNow}
             ON CONFLICT DO NOTHING`,
          )
          .bind(await jobIdFor(order.id, 1), order.id, snap.supplier, now, now, ...paidArgs),
        // Commits with the claim: stepRecheck (#63) holds the job on this note.
        ...(mismatch ? orderEventStatements(db, { orderId: order.id, version: v + 1, kind: "note", actor: { kind: "system" }, detail: { code: "address_mismatch" }, now }) : []),
      ]);
      if (res[0].meta.changes === 1) {
        if (mismatch) alert("payment_address_mismatch", { order_id: order.id });
        paymentResult(env, "paid");
        return { outcome: "claimed", orderId: order.id };
      }
    } catch (e) {
      // A concurrent claim won the same version (UNIQUE order_events seq).
      if (!/UNIQUE/i.test((e as Error).message)) throw e;
    }
    order = (await findOrder(db, order.id))!;
    if (order.payment_intent_id === pi) return { outcome: "duplicate", orderId: order.id };
    if (order.version !== v) return again();
  }

  // Paid but cannot claim. Choose: unfulfillable (this payment was meant for
  // this order) or surplus (the order has another payment, or this is an
  // old attempt).
  order = (await findOrder(db, order.id))!;
  if (order.payment_intent_id === pi) return { outcome: "duplicate", orderId: order.id };
  const surplus = order.payment_intent_id !== null || !currentAttempt || !["awaiting_payment", "cancelled"].includes(order.status);
  const refundId = newId("rf");
  const refundRow = (reason: string) =>
    db
      .prepare(
        `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, dedupe_key, requested_by, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?, 'system', ?, ?`,
      )
      .bind(refundId, order.id, pi, amount, amount, (session.currency ?? snap.currency).toUpperCase(), reason, `refund:${refundId}`, `auto:${pi}`, now, now);

  try {
    if (surplus) {
      await db.batch([
        refundRow("duplicate_payment"),
        ...orderEventStatements(db, { orderId: order.id, version: order.version, kind: "payment_event", actor: { kind: "system", ref: refundId }, detail: { code: "surplus_payment", refund_id: refundId }, now }),
      ]);
      alert("payment_surplus", { order_id: order.id, refund_id: refundId });
      await executeRefund(env, db, refundId);
      return { outcome: "surplus_refunded", orderId: order.id };
    }
    const reason = session.clientReferenceId !== order.id ? "reference_mismatch"
      : (session.currency ?? "").toUpperCase() !== snap.currency ? "currency_mismatch"
      : amount !== snap.total_minor ? "amount_mismatch"
      : order.status === "cancelled" ? "order_cancelled"
      : "claim_guard";
    const [moved] = await db.batch([
      ...transitionStatements(db, {
        orderId: order.id,
        from: order.status,
        to: "paid_unfulfillable",
        version: order.version,
        actor: { kind: source === "webhook" ? "payment_webhook" : "sweeper", ref: attempt.id },
        detail: { code: reason },
        now,
        set: { payment_intent_id: pi, captured_minor: amount },
      }),
      db
        .prepare(`UPDATE checkout_attempts SET status = 'complete', session_id = COALESCE(session_id, ?), closed_at = ? WHERE id = ? AND status IN ('creating', 'open', 'expired')
                    AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'paid_unfulfillable' AND payment_intent_id = ?)`)
        .bind(session.id, now, attempt.id, order.id, pi),
      db
        .prepare(
          `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, dedupe_key, requested_by, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, 'unfulfillable', 'created', ?, ?, 'system', ?, ?
            WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'paid_unfulfillable' AND payment_intent_id = ?)`,
        )
        .bind(refundId, order.id, pi, amount, amount, (session.currency ?? snap.currency).toUpperCase(), `refund:${refundId}`, `auto:${pi}`, now, now, order.id, pi),
    ]);
    if ((moved.meta.changes ?? 0) === 0) return again();
    paymentResult(env, "unfulfillable");
    alert("payment_unfulfillable", { order_id: order.id, code: reason, refund_id: refundId });
    await executeRefund(env, db, refundId);
    return { outcome: "unfulfillable", orderId: order.id };
  } catch (e) {
    // refunds_block_on_dispute: a retry of this delivery would fail the same
    // way until the provider gives up, so record it for the sweeper instead.
    if (surplus && /dispute_open/.test((e as Error).message)) {
      await holdSurplus(db, order.id, pi, session.id, now);
      return { outcome: "surplus_held", orderId: order.id };
    }
    // Lost a race to the same refund (dedupe) or the same version: the
    // winner's state is the answer on the next delivery.
    if (/UNIQUE|refund_exceeds_captured/i.test((e as Error).message)) {
      const r = await refundFor(db, pi);
      if (r) return { outcome: r.reason === "unfulfillable" ? "unfulfillable" : "surplus_refunded", orderId: order.id };
    }
    throw e;
  }
}
