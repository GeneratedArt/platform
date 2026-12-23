// Bounce and complaint handling (REL-110 #33).
//
// POST /v1/webhooks/mail/:transport — no cookie, exempt from the Origin
// check; authenticated by an HMAC over the raw body.
//
// The primary provider, Cloudflare, publishes its events to a Queue instead:
// see queue.ts. This webhook is a PROVIDER-NEUTRAL PLACEHOLDER for the
// fallback, which is an open owner decision (REL-004b #26). Until it is
// chosen, every transport uses this scheme:
//   header  x-ga-mail-signature: t=<unix seconds>,v1=<hex HMAC-SHA-256(MAIL_WEBHOOK_SECRET, "<t>.<raw body>")>
//   body    {"events":[{"id","type":"delivered"|"bounced"|"complained","message_id","bounce":"hard"|"soft"}]}
// A provider adapter later maps its payload to the same normalised event
// and keeps handleMailEvents() unchanged.
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { getMessageByProviderId, hasEvent, recordEventStmt, setStatusStmt, suppressStmt } from "../db/mail";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const WEBHOOK_TRANSPORTS = new Set(["mock", "cloudflare", "http"]);
export const WEBHOOK_MAX_BYTES = 64 * 1024;
export const SIGNATURE_TOLERANCE_S = 300;

export interface MailEvent {
  id: string;
  type: "delivered" | "bounced" | "complained";
  message_id: string;
  bounce?: "hard" | "soft";
  /** HMAC of the recipient, when the provider names it. Never read from a webhook body. */
  to_hmac?: string;
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  let hex = "";
  for (const b of new Uint8Array(sig)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signWebhookBody(secret: string, body: string, t = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${body}`)}`;
}

export async function verifyWebhookSignature(secret: string, header: string | undefined, body: string, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(now - t) > SIGNATURE_TOLERANCE_S || typeof parts.v1 !== "string") return false;
  return timingSafeEqualHex(await hmacHex(secret, `${t}.${body}`), parts.v1.toLowerCase());
}

function parseEvents(raw: unknown): MailEvent[] | null {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { events?: unknown }).events)
    ? ((raw as { events: unknown[] }).events)
    : null;
  if (!list || list.length > 100) return null;
  const out: MailEvent[] = [];
  for (const e of list) {
    if (!e || typeof e !== "object") return null;
    const { id, type, message_id, bounce } = e as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || id.length > 200) return null;
    if (type !== "delivered" && type !== "bounced" && type !== "complained") return null;
    if (typeof message_id !== "string" || message_id.length === 0 || message_id.length > 200) return null;
    if (bounce !== undefined && bounce !== "hard" && bounce !== "soft") return null;
    out.push({ id, type, message_id, bounce: bounce as MailEvent["bounce"] });
  }
  return out;
}

// Applies normalised events. Idempotent per (transport, event id). A hard
// bounce or a complaint suppresses the address (by HMAC) for every future
// sendMail; a soft bounce and a delivery change nothing. The event is
// recorded in the same batch as its effect, so one that fails half-way is
// applied when the provider sends it again.
export async function handleMailEvents(db: D1Database, transport: string, events: MailEvent[]): Promise<{ applied: number }> {
  const now = Math.floor(Date.now() / 1000);
  let applied = 0;
  for (const ev of events) {
    if (await hasEvent(db, transport, ev.id)) continue;
    const stmts = [recordEventStmt(db, transport, ev.id, ev.type, now)];
    if (ev.type === "complained" || (ev.type === "bounced" && ev.bounce !== "soft")) {
      const msg = await getMessageByProviderId(db, transport, ev.message_id);
      const address = ev.to_hmac ?? msg?.to_hmac;
      if (address) stmts.push(suppressStmt(db, address, ev.type === "complained" ? "complaint" : "bounce", now));
      if (msg) stmts.push(setStatusStmt(db, msg.id, ev.type));
    }
    await db.batch(stmts);
    applied += 1;
  }
  return { applied };
}

export async function mailWebhookHandler(c: Ctx) {
  const transport = c.req.param("transport") ?? "";
  if (!WEBHOOK_TRANSPORTS.has(transport)) return c.json({ error: "unknown_transport" }, 404);
  const db = c.env.CONSUMER_DB;
  const secret = c.env.MAIL_WEBHOOK_SECRET;
  if (!db || !secret) return c.json({ error: "mail_unconfigured" }, 503);
  const len = Number(c.req.header("content-length") ?? "0");
  if (len > WEBHOOK_MAX_BYTES) return c.json({ error: "payload_too_large" }, 413);
  const body = await c.req.text();
  if (new TextEncoder().encode(body).length > WEBHOOK_MAX_BYTES) return c.json({ error: "payload_too_large" }, 413);
  if (!(await verifyWebhookSignature(secret, c.req.header("x-ga-mail-signature"), body))) {
    return c.json({ error: "bad_signature" }, 401);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  const events = parseEvents(parsed);
  if (!events) return c.json({ error: "invalid_body" }, 400);
  await handleMailEvents(db, transport, events);
  return c.json({ ok: true });
}
