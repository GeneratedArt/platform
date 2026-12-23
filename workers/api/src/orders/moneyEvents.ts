// Refund and dispute events (REL-410 #61): applied after a re-fetch, and
// replayed when they could not be applied at first. Shared by the payment
// webhook and the sweeper (#64).
//
// Waiting events live in `webhook_events` with outcome `deferred`:
//   processed_at NULL  REFUNDS_ENABLED was off: replayed once it is back on,
//                      however long that takes
//   processed_at set   the payment is not in the ledger yet (a dispute can
//                      arrive before the paid claim), or an open dispute
//                      blocks the refund row: tried again after every claim,
//                      every 5 minutes for an hour, then hourly. After three
//                      days an unknown payment is `ignored`; the daily ledger
//                      match (#79) reports what the provider holds and we do not

import type { Env } from "../types";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { applyRefundEvent, refundsEnabled } from "./refunds";
import { applyDisputeEvent } from "./disputes";
import { commerceAlert, commerceLog } from "../lib/commerceLog";

const REFUND_TYPES = new Set(["refund.created", "refund.updated", "refund.failed", "charge.refund.updated"]);
export const CHARGE_REFUNDED = "charge.refunded"; // stored with the payment's id as object: list its refunds
const DISPUTE_TYPES = new Set(["charge.dispute.created", "charge.dispute.updated", "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated", "charge.dispute.closed"]);

export const isMoneyEvent = (type: string): boolean => REFUND_TYPES.has(type) || DISPUTE_TYPES.has(type) || type === CHARGE_REFUNDED;

export type MoneyOutcome = "claimed" | "ignored" | "deferred"; // `claimed`: re-fetched and applied to the ledger

export async function applyMoneyEvent(env: Env, type: string, objectId: string): Promise<{ outcome: MoneyOutcome; orderId: string | null }> {
  const client = getPaymentClient(env);
  let orderId: string | null = null;
  let waits = false;
  try {
    if (DISPUTE_TYPES.has(type)) {
      const r = await applyDisputeEvent(env, await client.retrieveDispute(objectId));
      orderId = r.orderId;
      waits = r.result === "unknown_payment";
    } else {
      const refunds = type === CHARGE_REFUNDED ? await client.listRefunds(objectId) : [await client.retrieveRefund(objectId)];
      for (const x of refunds) {
        const r = await applyRefundEvent(env, x);
        orderId = r.orderId ?? orderId;
        waits ||= r.result === "unknown_payment" || r.result === "deferred";
      }
    }
  } catch (e) {
    // An object the provider does not know (another account, a test event):
    // nothing to apply. Other errors make the provider retry.
    if (!(e instanceof PaymentError && e.code === "not_found")) throw e;
  }
  return { outcome: waits ? "deferred" : orderId ? "claimed" : "ignored", orderId };
}

const HOUR = 3600;
const GIVE_UP_S = 3 * 86_400;

/** Applies waiting events, oldest first. `all`: right after a claim, whatever their age. */
export async function replayMoneyEvents(env: Env, opts: { now: number; limit: number; all?: boolean }): Promise<{ checked: number; repaired: number }> {
  const db = env.CONSUMER_DB!;
  const out = { checked: 0, repaired: 0 };
  if (!refundsEnabled(env)) return out;
  const rows = await db
    .prepare(
      `SELECT provider, event_id, type, object_id, received_at, processed_at FROM webhook_events
        WHERE outcome = 'deferred' AND object_id IS NOT NULL AND (type LIKE 'charge.dispute.%' OR type LIKE 'refund.%' OR type IN ('charge.refund.updated', 'charge.refunded'))
          AND (? OR processed_at IS NULL OR received_at > ? OR (? - received_at) % ${HOUR} < 300 OR received_at <= ?)
        ORDER BY received_at LIMIT ?`,
    )
    .bind(opts.all ? 1 : 0, opts.now - HOUR, opts.now, opts.now - GIVE_UP_S, opts.limit)
    .all<{ provider: string; event_id: string; type: string; object_id: string; received_at: number; processed_at: number | null }>();
  for (const e of rows.results ?? []) {
    if (!isMoneyEvent(e.type)) continue;
    out.checked++;
    try {
      const r = await applyMoneyEvent(env, e.type, e.object_id);
      // An open dispute has an order and can last months: keep waiting.
      const outcome = r.outcome === "deferred" && !r.orderId && e.received_at <= opts.now - GIVE_UP_S ? "ignored" : r.outcome;
      if (outcome === "claimed") out.repaired++;
      await db.prepare(`UPDATE webhook_events SET processed_at = ?, outcome = ?, order_id = COALESCE(order_id, ?) WHERE provider = ? AND event_id = ? AND outcome = 'deferred'`).bind(opts.now, outcome, r.orderId, e.provider, e.event_id).run();
    } catch (err) {
      if (!(err instanceof PaymentError)) commerceAlert("money_event_replay_failed", { event_id: e.event_id, type: e.type });
      else commerceLog("money_event_replay_provider_error", { event_id: e.event_id, code: err.code }, "warn");
    }
  }
  return out;
}
