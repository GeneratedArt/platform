// Disputes (REL-410 #61), applied after re-fetching the dispute.
//
// Opened (one batch): upsert `disputes`; order -> disputed with
// resume_status = previous status; queued jobs -> held (the workflow's
// queued -> submitting claim then matches nothing); `created` refund rows
// of the disputed payment -> cancelled (a second payment's row waits). While open, trigger refunds_block_on_dispute refuses refunds.
//
// Closed, first time only:
//   won | warning_closed -> back to resume_status when fulfilment was
//     already with the supplier (in_production, shipped, delivered) or the
//     order was refunded; otherwise needs_attention with the job still held,
//     for an operator to release or refund.
//   lost -> the order stays disputed, dispute_outcome = 'lost', held and
//     queued jobs -> cancelled, no refund row.
// A dispute first seen already closed records the row (and the lost
// outcome) without a status change. Evidence is submitted by an operator
// in the provider dashboard in this release; due_by feeds the #76 queue.

import type { Env } from "../types";
import { CLOSED_DISPUTE, type ProviderDispute } from "../payments/types";
import type { OrderRow } from "../db/orders";
import { isAllowed, orderEventStatements, transitionStatements, type OrderStatus } from "./state";
import { commerceAlert } from "../lib/commerceLog";
import { emit } from "../analytics/emit";
import { certificateStatement, certificatesEnabled } from "../certificates/issue";

const alert = commerceAlert;
const nowS = () => Math.floor(Date.now() / 1000);

// Back to these after a won dispute; anything earlier needs an operator.
const RESUMABLE: ReadonlySet<OrderStatus> = new Set(["in_production", "shipped", "delivered", "refunded"]);

export type DisputeResult = "opened" | "updated" | "closed_won" | "closed_lost" | "recorded" | "noop" | "unknown_payment";

interface DisputeRow {
  id: string;
  order_id: string;
  status: string;
  closed_at: number | null;
  outcome: string | null;
}

export async function applyDisputeEvent(env: Env, d: ProviderDispute): Promise<{ result: DisputeResult; orderId: string | null }> {
  const db = env.CONSUMER_DB!;
  for (let attempt = 0; attempt < 4; attempt++) {
    const order = d.paymentIntentId ? await db.prepare(`SELECT * FROM orders WHERE payment_intent_id = ?`).bind(d.paymentIntentId).first<OrderRow>() : null;
    if (!order) {
      alert("dispute_unknown_payment", { dispute_id: d.id });
      return { result: "unknown_payment", orderId: null };
    }
    const prior = await db.prepare(`SELECT id, order_id, status, closed_at, outcome FROM disputes WHERE id = ?`).bind(d.id).first<DisputeRow>();
    const closed = CLOSED_DISPUTE.has(d.status);
    const outcome = closed ? d.status : null;
    const now = nowS();
    const upsert = db
      .prepare(
        `INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, due_by, outcome, opened_at, closed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           status = CASE WHEN disputes.closed_at IS NULL THEN excluded.status ELSE disputes.status END,
           due_by = excluded.due_by, amount_minor = excluded.amount_minor, updated_at = excluded.updated_at,
           outcome = COALESCE(disputes.outcome, excluded.outcome), closed_at = COALESCE(disputes.closed_at, excluded.closed_at)`,
      )
      .bind(d.id, order.id, d.paymentIntentId, d.amountMinor, d.currency, d.reason, d.status, d.dueBy, outcome, now, closed ? now : null, now);

    if (prior?.closed_at) return { result: "noop", orderId: order.id };

    let stmts: D1PreparedStatement[] = [upsert];
    let result: DisputeResult = prior ? "updated" : "recorded";
    const actor = { kind: "payment_webhook" as const, ref: d.id };

    if (!closed) {
      if (order.status !== "disputed" && isAllowed(order.status, "disputed")) {
        stmts.push(
          ...transitionStatements(db, { orderId: order.id, from: order.status, to: "disputed", version: order.version, actor, detail: { dispute_id: d.id }, now }),
          db.prepare(`UPDATE production_jobs SET state = 'held', last_error_code = 'dispute_open', updated_at = ? WHERE order_id = ? AND state = 'queued'`).bind(now, order.id),
          db.prepare(`UPDATE refunds SET state = 'cancelled', failure_code = 'dispute_open', updated_at = ? WHERE order_id = ? AND payment_intent_id = ? AND state = 'created'`).bind(now, order.id, d.paymentIntentId),
        );
        result = "opened";
      } else if (prior && prior.status === d.status) {
        return { result: "noop", orderId: order.id };
      }
    } else if (order.status === "disputed") {
      if (d.status === "lost") {
        stmts.push(
          ...orderEventStatements(db, { orderId: order.id, version: order.version, kind: "dispute", actor, detail: { dispute_id: d.id, outcome: "lost" }, now, set: { dispute_outcome: "lost" } }),
          db.prepare(`UPDATE production_jobs SET state = 'cancelled', last_error_code = 'dispute_lost', updated_at = ? WHERE order_id = ? AND state IN ('queued', 'held')`).bind(now, order.id),
        );
        result = "closed_lost";
      } else {
        const resume = order.resume_status as OrderStatus | null;
        const to: OrderStatus = resume && RESUMABLE.has(resume) ? resume : "needs_attention";
        stmts.push(...transitionStatements(db, { orderId: order.id, from: "disputed", to, version: order.version, actor, detail: { dispute_id: d.id, outcome: d.status }, now, set: { dispute_outcome: "won" } }));
        // #86: shipped or delivered while the dispute was open.
        if ((to === "shipped" || to === "delivered") && certificatesEnabled(env)) {
          stmts.push(certificateStatement(db, order.id, now, { sql: `EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ? AND status = ?)`, binds: [order.id, order.version + 1, to] }));
        }
        result = "closed_won";
      }
    } else if (d.status === "lost") {
      stmts.push(...orderEventStatements(db, { orderId: order.id, version: order.version, kind: "dispute", actor, detail: { dispute_id: d.id, outcome: "lost" }, now, set: { dispute_outcome: "lost" } }));
      result = "closed_lost";
    }

    try {
      const res = await db.batch(stmts);
      // A stale order version: the order UPDATE (second statement) changed nothing.
      if (stmts.length > 1 && (res[1].meta.changes ?? 0) === 0) continue;
    } catch (e) {
      if (/UNIQUE|dispute_closed/i.test((e as Error).message)) continue;
      throw e;
    }
    if (result === "opened") {
      alert("dispute_opened", { order_id: order.id, dispute_id: d.id, due_by: d.dueBy });
      emit(env, "order_issue", { type: "dispute" }); // type only, no id
    }
    if (result === "closed_won" || result === "closed_lost") alert("dispute_closed", { order_id: order.id, dispute_id: d.id, outcome: d.status });
    return { result, orderId: order.id };
  }
  throw new Error("dispute_apply_contended");
}

export async function hasOpenDispute(db: D1Database, orderId: string): Promise<boolean> {
  return !!(await db.prepare(`SELECT 1 AS x FROM disputes WHERE order_id = ? AND closed_at IS NULL LIMIT 1`).bind(orderId).first());
}
