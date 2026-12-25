// Bounces and complaints from Cloudflare Email Sending (REL-110 #33).
//
// Cloudflare publishes them to a Queue, not to a webhook; the Queue is the
// authentication. Shapes read in Cloudflare's reference on 2026-12-23
// (email-service/reference/event-subscriptions, eventSchemaVersion 1).
//
// The address in the event is what gets suppressed. The reference does not
// say that `payload.messageId` equals the id `send()` returned, so that id
// only marks our own row when it happens to match.
//
// Never logged: recipient, sender, subject or the SMTP response.
import type { Env } from "../types";
import { logEvent } from "../lib/log";
import { addressHmac, normaliseAddress } from "./index";
import { handleMailEvents, type MailEvent } from "./events";

const PREFIX = "cf.email.sending.message.";

/** The event, `null` when it asks nothing of us, `undefined` when its shape is not the documented one. */
export function parseCloudflareEvent(body: unknown): (MailEvent & { recipient: string }) | null | undefined {
  if (!body || typeof body !== "object") return undefined;
  const { type, payload } = body as { type?: unknown; payload?: unknown };
  if (typeof type !== "string" || !type.startsWith(PREFIX)) return undefined;
  const kind = type.slice(PREFIX.length);
  if (kind !== "bounced" && kind !== "complained") return null; // delivered, deferred, failed, rejected
  if (!payload || typeof payload !== "object") return undefined;
  const p = payload as { eventId?: unknown; messageId?: unknown; recipient?: unknown; bounce?: { type?: unknown } | null };
  const recipient = typeof p.recipient === "string" ? normaliseAddress(p.recipient) : null;
  if (typeof p.eventId !== "string" || !p.eventId || p.eventId.length > 200 || !recipient) return undefined;
  const bounce = p.bounce?.type;
  if (kind === "bounced" && bounce !== "hard" && bounce !== "soft") return undefined;
  return {
    id: p.eventId,
    type: kind,
    message_id: typeof p.messageId === "string" ? p.messageId : "",
    ...(kind === "bounced" ? { bounce: bounce as "hard" | "soft" } : {}),
    recipient,
  };
}

/** Each message stands alone: one that fails is retried, the rest are not. */
export async function handleMailQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const m of batch.messages) {
    try {
      const ev = parseCloudflareEvent(m.body);
      if (ev === undefined) {
        // Retrying cannot change its shape.
        logEvent("mail", { transport: "cloudflare", status: "event_unreadable" }, "error");
      } else if (ev) {
        if (!env.CONSUMER_DB) throw new Error("no_database");
        const { recipient, ...event } = ev;
        await handleMailEvents(env.CONSUMER_DB, "cloudflare", [{ ...event, to_hmac: await addressHmac(env, recipient) }]);
      }
      m.ack();
    } catch {
      logEvent("mail", { transport: "cloudflare", status: "event_failed" }, "error");
      m.retry();
    }
  }
}
