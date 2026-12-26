// What the order page may state about an order, read from our own records.
// Read-only: nothing here changes a row or calls a provider or supplier.

import { REFUND_FAILED_OPEN_SQL, type OrderRow } from "../db/orders";

/**
 * Whether the print partner was given this order: the image file, the name
 * and the address. `sent` counts a job being submitted, one the partner
 * refused, and an order that was cancelled afterwards. `unknown`: a submit
 * began and was taken back, and no answer tells whether it had arrived.
 */
export type PartnerHas = "nothing" | "sent" | "unknown";
export async function partnerHas(db: D1Database, orderId: string): Promise<PartnerHas> {
  const r = await db
    .prepare(
      `SELECT COUNT(s.job_id) AS begun,
              COALESCE(SUM(j.supplier_order_id IS NOT NULL OR s.submitted_at IS NOT NULL OR s.failure_code IS NOT NULL OR j.state IN ('submitting', 'submitted', 'in_production', 'shipped', 'delivered')), 0) AS sent
         FROM production_jobs j LEFT JOIN supplier_jobs s ON s.job_id = j.id WHERE j.order_id = ?`,
    )
    .bind(orderId)
    .first<{ begun: number; sent: number }>();
  return r!.sent > 0 ? "sent" : r!.begun > 0 ? "unknown" : "nothing";
}

// Statuses in which everything the order's payment captured goes back.
const ALL_OWED: ReadonlySet<string> = new Set(["cancelled", "paid_unfulfillable", "refund_pending", "refund_failed"]);
// A refund row closed because the provider had already returned money.
const RETURNED_FIRST = new Set(["unrecorded_provider_refund", "provider_refunded_first"]);

interface Row { pi: string; captured: number; amount: number; line: string | null; reason: string; state: string; code: string | null; by_whom: string }
/**
 * Refunds of parts: whether each failed one has a refund of its own in its
 * place, of at least its amount and not of another print. One refund settles
 * one failed row. The latest failed row has the fewest to choose from, so it
 * goes first and takes the smallest that is enough.
 */
function eachMadeAgain(rows: Row[], stands: (r: Row) => boolean): boolean {
  const free = new Set(rows.filter(stands));
  return rows.every((_, n) => {
    const i = rows.length - 1 - n, r = rows[i];
    if (r.state !== "failed") return true;
    const [best] = [...free]
      .filter((x) => x.amount >= r.amount && (!x.line || !r.line || x.line === r.line) && (rows.indexOf(x) > i || (RETURNED_FIRST.has(r.code ?? "") && x.by_whom === "provider_dashboard")))
      .sort((a, b) => Number(b.line === r.line) - Number(a.line === r.line) || a.amount - b.amount);
    return !!best && free.delete(best);
  });
}

/** Whether a failed refund is in the queue a person works through: the rule of the workbench and its alert. */
export const refundWithTeam = async (db: D1Database, orderId: string): Promise<boolean> =>
  !!(await db.prepare(`SELECT 1 AS x FROM orders o WHERE o.id = ? AND ${REFUND_FAILED_OPEN_SQL}`).bind(orderId).first());

/**
 * What is still owed after a refund failed. 0: nothing, for example because
 * the money went back another way. null: a refund is open and our records do
 * not say how much is owed, or a bank decides about the payment.
 */
export async function owedMinor(db: D1Database, o: Pick<OrderRow, "id" | "status" | "payment_intent_id" | "captured_minor">): Promise<number | null> {
  const rows =
    (
      await db
        .prepare(`SELECT payment_intent_id AS pi, payment_captured_minor AS captured, amount_minor AS amount, order_line_id AS line, reason, state, failure_code AS code, requested_by AS by_whom FROM refunds WHERE order_id = ? ORDER BY created_at, rowid`)
        .bind(o.id)
        .all<Row>()
    ).results ?? [];
  if (!rows.some((r) => r.state === "failed")) return 0;
  const unsure = await db
    .prepare(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM disputes WHERE order_id = ?1 AND (closed_at IS NULL OR outcome = 'lost'))
          OR EXISTS (SELECT 1 FROM order_events WHERE order_id = ?1 AND kind = 'note' AND json_extract(detail_json, '$.code') = 'refund_ledger_mismatch')`,
    )
    .bind(o.id)
    .first();
  if (unsure) return null;
  let owed = 0;
  for (const pi of new Set(rows.filter((r) => r.state === "failed").map((r) => r.pi))) {
    const mine = rows.filter((r) => r.pi === pi);
    const own = pi === o.payment_intent_id;
    // An operator recorded that it went back another way.
    if (own && o.status === "refunded") continue;
    const stands = (r: Row) => ["created", "pending", "succeeded"].includes(r.state);
    const left = (own ? o.captured_minor : mine[0].captured) - mine.filter(stands).reduce((n, r) => n + r.amount, 0);
    if (left <= 0) continue;
    // All of it goes back: the order has ended, or it is a second payment.
    if (own ? ALL_OWED.has(o.status) : mine.some((r) => r.reason === "duplicate_payment")) owed += left;
    else if (!eachMadeAgain(mine, stands)) return null;
  }
  return owed;
}
