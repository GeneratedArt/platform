// Automatic refunds raised by the claim (REL-404 #60). REL-410 (#61) owns
// refund events, limits and disputes; this file only creates the provider
// refund for a `refunds` row in `created`, with key refund:{row id}.

import type { Env } from "../types";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { findOrder, type RefundRow } from "../db/orders";
import { transitionStatements } from "./state";

export async function executeRefund(env: Env, db: D1Database, refundId: string): Promise<"pending" | "succeeded" | "failed" | "skipped" | "provider_error"> {
  const row = await db.prepare(`SELECT * FROM refunds WHERE id = ?`).bind(refundId).first<RefundRow>();
  if (!row || row.state !== "created") return "skipped";
  let refund;
  try {
    refund = await getPaymentClient(env).createRefund({
      idempotencyKey: row.idempotency_key,
      paymentIntentId: row.payment_intent_id,
      amountMinor: row.amount_minor,
      reason: row.reason === "duplicate_payment" ? "duplicate" : null,
      metadata: { order_id: row.order_id, refund_id: row.id },
    });
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    // Left in `created`: the sweeper (#64) retries with the same key.
    console.error(JSON.stringify({ event: "alert_refund_create_failed", order_id: row.order_id, refund_id: row.id, code: e.code }));
    return "provider_error";
  }
  const state = refund.status === "succeeded" ? "succeeded" : refund.status === "failed" || refund.status === "canceled" ? "failed" : "pending";
  const now = Math.floor(Date.now() / 1000);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE refunds SET state = ?, provider_refund_id = ?, updated_at = ? WHERE id = ? AND state = 'created'`)
      .bind(state, refund.id, now, row.id),
  ];
  // A full automatic refund moves an unfulfillable order on; a surplus
  // (duplicate payment) refund leaves the order as it is.
  const order = await findOrder(db, row.order_id);
  if (order && row.reason === "unfulfillable" && order.status === "paid_unfulfillable" && order.payment_intent_id === row.payment_intent_id) {
    stmts.push(
      ...transitionStatements(db, {
        orderId: order.id,
        from: "paid_unfulfillable",
        to: "refund_pending",
        version: order.version,
        actor: { kind: "system", ref: row.id },
        detail: { refund_id: row.id, reason: row.reason },
        now,
      }),
    );
  }
  await db.batch(stmts);
  return state;
}
