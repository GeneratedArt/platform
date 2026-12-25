// Closing an order nobody has paid (REL-406 #66, and the deletions of #77 and
// #52). The open payment page is expired at the provider and read back before
// the order is cancelled; a page found paid is claimed instead.
import type { Env } from "../types";
import { findOrder } from "../db/orders";
import { commerceLog } from "../lib/commerceLog";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { fulfilCheckout } from "./claim";
import { settleCreating } from "./handlers";
import { transitionStatements } from "./state";

/** Expire the open session and read it back; true when the order may be
 *  cancelled, false when the session was paid (and has been claimed). */
export async function closeUnpaid(env: Env, orderId: string, now: number): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  const a = await db
    .prepare(`SELECT id, session_id, status FROM checkout_attempts WHERE order_id = ? AND status IN ('creating', 'open') LIMIT 1`)
    .bind(orderId)
    .first<{ id: string; session_id: string | null; status: string }>();
  if (!a) return true;
  if (!a.session_id) {
    // A session may exist at the provider without its id stored yet; the
    // step is retried by the daily job rather than guessed.
    throw new Error("attempt_creating");
  }
  const client = getPaymentClient(env);
  try {
    await client.expireSession(a.session_id);
  } catch (e) {
    if (!(e instanceof PaymentError && e.code === "invalid_request")) throw e;
  }
  const back = await client.retrieveSession(a.session_id);
  if (back.status === "complete") {
    await fulfilCheckout(env, db, back, "sweeper");
    return false;
  }
  if (back.status !== "expired") throw new Error("session_not_expired");
  await db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE id = ? AND status IN ('creating', 'open')`).bind(now, a.id).run();
  return true;
}

/** After closeUnpaid said the session can no longer be paid. */
export async function cancelUnpaid(db: D1Database, orderId: string, reason: "account_deleted" | "piece_deleted", now: number): Promise<void> {
  const o = await db.prepare("SELECT version FROM orders WHERE id = ? AND status = 'awaiting_payment'").bind(orderId).first<{ version: number }>();
  if (!o) return;
  await db.batch(transitionStatements(db, { orderId, from: "awaiting_payment", to: "cancelled", version: o.version, actor: { kind: "customer" }, detail: { reason }, now }));
}

export type UnpaidOutcome = "cancelled" | "already_paid" | "payment_pending" | "provider_unavailable" | "not_found";

/** The buyer cancels an order that is not paid. Never touches a paid one, and
 *  gives the same answer however often it is asked. */
export async function cancelUnpaidOrder(env: Env, orderId: string, reason: string | null, now: number): Promise<UnpaidOutcome> {
  const db = env.CONSUMER_DB!;
  for (let i = 0; i < 4; i++) {
    // The version is read before the provider is asked. A payment page opened
    // meanwhile (another tab) moves it, so the update below then finds nothing
    // and that page is closed as well.
    const o = await findOrder(db, orderId);
    if (!o) return "not_found";
    if (o.status === "cancelled" && o.paid_at === null) return "cancelled";
    if (o.status !== "awaiting_payment") return "already_paid";
    let closed: boolean;
    try {
      if (await settleCreating(env, o)) continue; // it moved the version
      closed = await closeUnpaid(env, orderId, now);
    } catch (e) {
      const msg = (e as Error).message;
      if (/UNIQUE/i.test(msg)) continue; // another write took this version: read again
      commerceLog("cancel_unpaid_failed", { order_id: orderId, code: e instanceof PaymentError ? e.code : /^[a-z_]{1,40}$/.test(msg) ? msg : "error" });
      return "provider_unavailable";
    }
    // Complete at the provider but not claimed: the bank has yet to confirm.
    if (!closed) return (await findOrder(db, orderId))!.status === "awaiting_payment" ? "payment_pending" : "already_paid";
    try {
      const [u] = await db.batch(transitionStatements(db, { orderId, from: "awaiting_payment", to: "cancelled", version: o.version, actor: { kind: "customer" }, detail: { reason: reason ?? "changed_mind" }, now }));
      if ((u.meta.changes ?? 0) === 1) {
        commerceLog("cancel_confirmed", { order_id: orderId, source: "customer" }, "info");
        return "cancelled";
      }
    } catch (e) {
      if (!/UNIQUE/i.test((e as Error).message)) throw e; // another write took this version: read again
    }
  }
  return "provider_unavailable";
}
