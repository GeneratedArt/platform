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
import { fulfilCheckout, type ClaimOutcome } from "./claim";
import { startOrderWorkflow, WorkflowStartError } from "./start";
import { sendReceiptMail } from "./receipt";
import { applyRefundEvent, refundsEnabled } from "./refunds";
import { applyDisputeEvent } from "./disputes";

// Starts fulfilment for the order's queued job after the claim commits.
// Never fails the webhook: a start that fails is logged, and the sweeper
// (#64) finds queued jobs with no started workflow.
async function startFulfilment(env: Env, db: D1Database, orderId: string): Promise<void> {
  try {
    const j = await db.prepare(`SELECT id FROM production_jobs WHERE order_id = ? AND state = 'queued' ORDER BY seq DESC LIMIT 1`).bind(orderId).first<{ id: string }>();
    if (!j) return;
    await startOrderWorkflow(env, j.id);
  } catch (e) {
    const code = e instanceof WorkflowStartError ? e.code : "start_failed";
    console.error(JSON.stringify({ event: "alert_workflow_start_failed", order_id: orderId, code }));
  }
}

// One receipt per paid order (#65); the minute drain retries a failure.
async function startReceipt(env: Env, orderId: string): Promise<void> {
  try {
    await sendReceiptMail(env, orderId);
  } catch {
    console.error(JSON.stringify({ event: "receipt_mail_failed", order_id: orderId, code: "storage" }));
  }
}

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
// REL-410 (#61): refund and dispute events, applied after a re-fetch.
const REFUND_TYPES = new Set(["refund.created", "refund.updated", "refund.failed", "charge.refund.updated"]);
const CHARGE_REFUNDED = "charge.refunded"; // object is a charge: list the payment's refunds
const DISPUTE_TYPES = new Set(["charge.dispute.created", "charge.dispute.updated", "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated", "charge.dispute.closed"]);

type Outcome = "claimed" | "duplicate" | "ignored" | "unfulfillable" | "deferred" | "error";

function storedOutcome(o: ClaimOutcome): Outcome {
  switch (o) {
    case "claimed": return "claimed";
    case "duplicate": return "duplicate";
    case "unfulfillable":
    case "surplus_refunded": return "unfulfillable";
    case "not_paid": return "deferred";
    default: return "ignored";
  }
}

export async function paymentsWebhookHandler(c: Context<{ Bindings: Env }>) {
  const env = c.env;
  const secrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_WEBHOOK_SECRET_PREV].filter((s): s is string => !!s);
  if (secrets.length === 0 || !env.CONSUMER_DB) return c.json({ error: "webhook_unconfigured" }, 503);
  const db = env.CONSUMER_DB;

  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_BODY) return c.json({ error: "too_large" }, 413);
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) return c.json({ error: "too_large" }, 413);

  const now = Math.floor(Date.now() / 1000);
  const v = await verifySignature(raw, c.req.header("stripe-signature"), secrets, now);
  if (!v.ok) {
    console.warn(JSON.stringify({ event: "webhook_signature_rejected", reason: v.reason }));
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
  const objectId = typeof event.data?.object?.id === "string" ? event.data.object.id : null;
  if (!eventId || !type) return c.json({ error: "invalid_signature" }, 400);
  if ((event.livemode === true) !== isProduction(env)) {
    console.error(JSON.stringify({ event: "alert_webhook_mode_mismatch", event_id: eventId, type }));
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
        await db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE session_id = ? AND status IN ('creating', 'open')`).bind(now, objectId).run();
        orderId = att?.order_id ?? null;
      }
    } else if (type === "checkout.session.async_payment_failed") {
      console.error(JSON.stringify({ event: "alert_async_payment_failed", event_id: eventId }));
    } else if ((REFUND_TYPES.has(type) || type === CHARGE_REFUNDED || DISPUTE_TYPES.has(type)) && objectId) {
      if (!refundsEnabled(env)) {
        // Stored and alerted; replayed once the flag returns.
        outcome = "deferred";
        console.error(JSON.stringify({ event: "alert_webhook_deferred", event_id: eventId, type }));
      } else {
        // `claimed` here means: re-fetched and applied to the ledger.
        const client = getPaymentClient(env);
        outcome = "claimed";
        try {
          if (DISPUTE_TYPES.has(type)) {
            orderId = (await applyDisputeEvent(env, await client.retrieveDispute(objectId))).orderId;
          } else if (type === CHARGE_REFUNDED) {
            const pi = typeof event.data?.object?.payment_intent === "string" ? event.data.object.payment_intent : null;
            if (pi) for (const r of await client.listRefunds(pi)) orderId = (await applyRefundEvent(env, r)).orderId ?? orderId;
            else outcome = "ignored";
          } else {
            orderId = (await applyRefundEvent(env, await client.retrieveRefund(objectId))).orderId;
          }
        } catch (e) {
          // An object the provider does not know (another account, a test
          // event): nothing to apply. Other errors make the provider retry.
          if (!(e instanceof PaymentError && e.code === "not_found")) throw e;
        }
        if (!orderId) outcome = "ignored";
      }
    } else if (type.startsWith("charge.dispute.") || type.startsWith("refund.") || type.startsWith("charge.refund")) {
      outcome = "deferred";
      console.error(JSON.stringify({ event: "alert_webhook_deferred", event_id: eventId, type }));
    }

    await db
      .prepare(`UPDATE webhook_events SET processed_at = ?, outcome = ?, order_id = COALESCE(order_id, ?) WHERE provider = ? AND event_id = ?`)
      .bind(Math.floor(Date.now() / 1000), outcome, orderId, PROVIDER, eventId)
      .run();
    if (startOrder) {
      const work = Promise.all([startFulfilment(env, db, startOrder), startReceipt(env, startOrder)]).then(() => undefined);
      const inline = defer(c, work);
      if (inline) await inline;
    }
    return c.json({ received: true });
  } catch (e) {
    const code = e instanceof PaymentError ? `payment_${e.code}` : "storage";
    console.error(JSON.stringify({ event: "webhook_processing_failed", event_id: eventId, type, code }));
    return c.json({ error: "storage_error" }, 500);
  }
}
