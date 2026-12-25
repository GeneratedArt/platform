// What the order page may state about an order, read from our own records.
// Read-only: nothing here changes a row or calls a provider or supplier.

import type { OrderRow } from "../db/orders";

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
const ALL_OWED: ReadonlySet<string> = new Set(["cancelled", "paid_unfulfillable", "refund_pending", "refunded", "refund_failed"]);
// A refund row closed because the provider had already returned money.
const RETURNED_FIRST = new Set(["unrecorded_provider_refund", "provider_refunded_first"]);

/**
 * What is still owed after a refund failed. 0: nothing, for example because
 * the money went back another way. null: a refund is open and our records do
 * not say how much is owed, or a bank decides about the payment.
 */
export async function owedMinor(db: D1Database, o: Pick<OrderRow, "id" | "status" | "payment_intent_id" | "captured_minor">): Promise<number | null> {
  const rows =
    (
      await db
        .prepare(`SELECT payment_intent_id AS pi, payment_captured_minor AS captured, amount_minor AS amount, reason, state, failure_code AS code, requested_by AS by_whom FROM refunds WHERE order_id = ? ORDER BY created_at, rowid`)
        .bind(o.id)
        .all<{ pi: string; captured: number; amount: number; reason: string; state: string; code: string | null; by_whom: string }>()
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
    const stands = (r: (typeof rows)[number]) => ["created", "pending", "succeeded"].includes(r.state);
    const left = (own ? o.captured_minor : mine[0].captured) - mine.filter(stands).reduce((n, r) => n + r.amount, 0);
    if (left <= 0) continue;
    // All of it goes back: the order has ended, or it is a second payment.
    if (own ? ALL_OWED.has(o.status) : mine.some((r) => r.reason === "duplicate_payment")) owed += left;
    // A part: settled once a refund of at least that amount stands in its place.
    else if (mine.some((r, i) => r.state === "failed" && !mine.some((x, k) => stands(x) && x.amount >= r.amount && (k > i || (RETURNED_FIRST.has(r.code ?? "") && x.by_whom === "provider_dashboard"))))) return null;
  }
  return owed;
}
