// POST /v1/webhooks/payments (REL-404 #60). No cookie, no Origin check: the
// provider signature over the raw body is the only authentication.
// Answers 200 only after the D1 writes commit; 500 makes the provider retry.
// The raw body, the signature header, emails and addresses are never logged
// or stored: webhook_events keeps ids, type, outcome and times only.

import type { Context } from "hono";
import type { Env } from "../types";
import { isProduction } from "../suppliers";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { verifySignature } from "../payments/webhook";
import { recordWebhookStatement } from "../db/orders";
import { countEvent } from "../db/ops";
import { paymentResult } from "./telemetry";
import { fulfilCheckout, type ClaimOutcome } from "./claim";
import { afterClaim } from "./afterClaim";
import { refundsEnabled } from "./refunds";
import { applyMoneyEvent, CHARGE_REFUNDED, isMoneyEvent } from "./moneyEvents";
import { commerceAlert, commerceLog } from "../lib/commerceLog";

function defer(c: Context<{ Bindings: Env }>, p: Promise<void>): Promise<void> | null {
  try {
    c.executionCtx.waitUntil(p);
    return null;
  } catch {
    return p; // no execution context (tests, scripts): run inline
  }
}

export const MAX_BODY = 256 * 1024;
const PROVIDER = "stripe";

const CLAIM_TYPES = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded"]);
type Outcome = "claimed" | "duplicate" | "ignored" | "unfulfillable" | "deferred" | "error";

function storedOutcome(o: ClaimOutcome): Outcome {
  switch (o) {
    case "claimed": return "claimed";
    case "duplicate": return "duplicate";
    case "unfulfillable":
    case "surplus_refunded": return "unfulfillable";
    case "surplus_held":
    case "not_paid": return "deferred";
    default: return "ignored";
  }
}

export async function paymentsWebhookHandler(c: Context<{ Bindings: Env }>) {
  const env = c.env;
  const secrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_WEBHOOK_SECRET_PREV].filter((s): s is string => !!s);
  if (secrets.length === 0 || !env.CONSUMER_DB) {
    // Once checkout is on, a missing secret loses every delivery (#81 W2).
    // Before that, a stray request must not page anyone.
    if (env.CHECKOUT_ENABLED === "1") await countEvent(env.CONSUMER_DB, "webhook_handler_error");
    return c.json({ error: "webhook_unconfigured" }, 503);
  }
  const db = env.CONSUMER_DB;

  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_BODY) return c.json({ error: "too_large" }, 413);
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) return c.json({ error: "too_large" }, 413);

  const now = Math.floor(Date.now() / 1000);
  const v = await verifySignature(raw, c.req.header("stripe-signature"), secrets, now);
  if (!v.ok) {
    commerceLog("webhook_signature_rejected", { reason: v.reason }, "warn");
    await countEvent(db, "webhook_sig_fail"); // #81 W1
    return c.json({ error: "invalid_signature" }, 400);
  }
  let event: { id?: unknown; type?: unknown; livemode?: unknown; data?: { object?: { id?: unknown; payment_intent?: unknown } } };
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid_signature" }, 400);
  }
  const eventId = typeof event.id === "string" ? event.id : null;
  const type = typeof event.type === "string" ? event.type : null;
  // charge.refunded carries a charge; its payment is what we can look up again.
  const ref = type === CHARGE_REFUNDED ? event.data?.object?.payment_intent : event.data?.object?.id;
  const objectId = typeof ref === "string" ? ref : null;
  if (!eventId || !type) return c.json({ error: "invalid_signature" }, 400);
  if ((event.livemode === true) !== isProduction(env)) {
    commerceAlert("webhook_mode_mismatch", { event_id: eventId, type });
    return c.json({ error: "mode_mismatch" }, 400);
  }

  try {
    const [ins] = await db.batch([recordWebhookStatement(db, { provider: PROVIDER, eventId, type, objectId, now })]);
    if (ins.meta.changes === 0) {
      const prior = await db.prepare(`SELECT processed_at FROM webhook_events WHERE provider = ? AND event_id = ?`).bind(PROVIDER, eventId).first<{ processed_at: number | null }>();
      if (prior?.processed_at) return c.json({ received: true });
      // An earlier delivery failed mid-way: process again (every step is idempotent).
    }

    let outcome: Outcome = "ignored";
    let orderId: string | null = null;
    let startOrder: string | null = null;
    let replayLater = false;
    if (CLAIM_TYPES.has(type) && objectId) {
      const session = await getPaymentClient(env).retrieveSession(objectId);
      const r = await fulfilCheckout(env, db, session, "webhook");
      outcome = storedOutcome(r.outcome);
      orderId = r.orderId;
      if ((r.outcome === "claimed" || r.outcome === "duplicate") && r.orderId) startOrder = r.orderId;
    } else if (type === "checkout.session.expired" && objectId) {
      // Confirm by re-fetch; mark only the attempt, never the order status.
      const session = await getPaymentClient(env).retrieveSession(objectId);
      if (session.status === "expired") {
        const att = await db.prepare(`SELECT order_id FROM checkout_attempts WHERE session_id = ?`).bind(objectId).first<{ order_id: string }>();
        const u = await db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE session_id = ? AND status IN ('creating', 'open')`).bind(now, objectId).run();
        if ((u.meta.changes ?? 0) > 0) paymentResult(env, "expired");
        orderId = att?.order_id ?? null;
      }
    } else if (type === "checkout.session.async_payment_failed") {
      commerceAlert("async_payment_failed", { event_id: eventId });
    } else if (isMoneyEvent(type) && objectId) {
      if (!refundsEnabled(env)) {
        // Stored and alerted; the sweeper replays it once the flag returns.
        outcome = "deferred";
        replayLater = true;
        commerceAlert("webhook_deferred", { event_id: eventId, type });
      } else {
        ({ outcome, orderId } = await applyMoneyEvent(env, type, objectId));
      }
    } else if (type.startsWith("charge.dispute.") || type.startsWith("refund.") || type.startsWith("charge.refund")) {
      outcome = "deferred";
      commerceAlert("webhook_deferred", { event_id: eventId, type });
    }

    await db
      .prepare(`UPDATE webhook_events SET processed_at = ?, outcome = ?, order_id = COALESCE(order_id, ?) WHERE provider = ? AND event_id = ?`)
      .bind(replayLater ? null : Math.floor(Date.now() / 1000), outcome, orderId, PROVIDER, eventId)
      .run();
    if (startOrder) {
      const work = afterClaim(env, db, startOrder);
      const inline = defer(c, work);
      if (inline) await inline;
    }
    return c.json({ received: true });
  } catch (e) {
    const code = e instanceof PaymentError ? `payment_${e.code}` : "storage";
    commerceLog("webhook_processing_failed", { event_id: eventId, type, code }, "error");
    await countEvent(db, "webhook_handler_error"); // #81 W2
    return c.json({ error: "storage_error" }, 500);
  }
}
