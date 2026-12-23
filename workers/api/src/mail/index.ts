// sendMail (REL-110 #33): one entry point for every transactional mail.
//
//   sendMail(env, {template, to, params, idempotencyKey})
//     → {status: 'sent'|'replayed'|'suppressed'|'failed', messageId}
//
// - A repeated idempotencyKey returns `replayed` and sends nothing.
// - A suppressed address returns `suppressed`, so callers keep a uniform
//   response (REL-103 start answers 202 either way).
// - Primary transport: a transient failure is retried once, then sent
//   through MAIL_FALLBACK_TRANSPORT; a permanent failure (invalid
//   recipient) is neither retried nor sent elsewhere.
// - Throws MailMisconfigured when no transport is configured, when the
//   mock is selected in production, or when MAIL_HMAC_KEY is missing.
// - Outside production only allow-listed recipient domains are mailed.
// - Logged: template, mail_messages.id, transport, status,
//   last_error_code. Never the address, subject, body or code.

import { logEvent } from "../lib/log";
import type { Env } from "../types";
import { renderTemplate } from "./templates/registry";
import { claimMessage, finishMessage, getMessageByKey, isSuppressed, reclaimFailedMessage } from "../db/mail";
import { asTransportError, type MailTransport, type OutgoingMail } from "./transports/types";
import { mockTransport } from "./transports/mock";
import { cloudflareTransport } from "./transports/cloudflare";
import { httpTransport } from "./transports/http";

export type SendStatus = "sent" | "replayed" | "suppressed" | "failed";

export interface SendMailInput {
  template: string;
  to: string;
  params: Record<string, unknown>;
  idempotencyKey: string;
}

export interface SendMailResult {
  status: SendStatus;
  messageId: string;
}

export class MailMisconfigured extends Error {
  constructor(public reason: string) {
    super("mail_misconfigured");
    this.name = "MailMisconfigured";
  }
}

const TRANSPORTS: Record<string, MailTransport> = {
  mock: mockTransport,
  cloudflare: cloudflareTransport,
  http: httpTransport,
};

export const DEFAULT_TEST_DOMAINS = ["example.com", "example.org", "example.net"];
const MOCK_FROM = "GeneratedArt <no-reply@example.invalid>";

export function isProductionEnv(env: Env): boolean {
  return env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production";
}

export function normaliseAddress(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().normalize("NFC").toLowerCase();
  if (s.length < 3 || s.length > 254) return null;
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@") || at === s.length - 1) return null;
  if (/[\s<>()",;:\\[\]]/.test(s)) return null;
  const domain = s.slice(at + 1);
  if (!/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(domain) && !/^xn--/.test(domain)) return null;
  return s;
}

export async function addressHmac(env: Env, normalised: string): Promise<string> {
  const keyRaw = env.MAIL_HMAC_KEY;
  if (!keyRaw || keyRaw.length < 32) throw new MailMisconfigured("hmac_key");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(keyRaw),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(normalised));
  let hex = "";
  for (const b of new Uint8Array(sig)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

interface MailConfig {
  primary: MailTransport;
  fallback: MailTransport | null;
  from: string;
  replyTo?: string;
  allowedDomains: string[] | null; // null = any (production)
}

export function resolveMailConfig(env: Env): MailConfig {
  const prod = isProductionEnv(env);
  const primaryName = (env.MAIL_TRANSPORT || "").trim();
  if (!primaryName) throw new MailMisconfigured("no_transport");
  const primary = TRANSPORTS[primaryName];
  if (!primary) throw new MailMisconfigured("unknown_transport");
  if (prod && primaryName === "mock") throw new MailMisconfigured("mock_in_production");
  const fbName = (env.MAIL_FALLBACK_TRANSPORT || "none").trim();
  let fallback: MailTransport | null = null;
  if (fbName !== "none" && fbName !== "") {
    fallback = TRANSPORTS[fbName] ?? null;
    if (!fallback) throw new MailMisconfigured("unknown_fallback");
    if (prod && fbName === "mock") throw new MailMisconfigured("mock_in_production");
    if (fallback === primary) fallback = null;
  }
  const from = env.MAIL_FROM || (primaryName === "mock" ? MOCK_FROM : "");
  if (!from) throw new MailMisconfigured("no_from");
  if (!env.CONSUMER_DB) throw new MailMisconfigured("no_database");
  const allowedDomains = prod
    ? null
    : (env.MAIL_ALLOWED_RECIPIENT_DOMAINS
        ? env.MAIL_ALLOWED_RECIPIENT_DOMAINS.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean)
        : DEFAULT_TEST_DOMAINS);
  return { primary, fallback, from, replyTo: env.MAIL_REPLY_TO || undefined, allowedDomains };
}

function logMail(fields: { template: string; id: string; transport: string | null; status: string; last_error_code: string | null }) {
  logEvent("mail", fields, fields.status === "failed" ? "warn" : "info");
}

const SENT_MARKER_S = 45 * 86_400; // past the 30 days a restore can go back
async function sha256Hex(v: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface SendMailOptions {
  // Test seam: replace transports by name.
  transports?: Partial<Record<string, MailTransport>>;
  // A caller with its own retry schedule (order mail drain, S07) may resend
  // a message whose last send failed under the same idempotency key. Sent,
  // queued and suppressed messages are still replayed, never resent.
  retryFailed?: boolean;
}

export async function sendMail(env: Env, input: SendMailInput, opts: SendMailOptions = {}): Promise<SendMailResult> {
  const cfg = resolveMailConfig(env);
  if (opts.transports) {
    cfg.primary = opts.transports[cfg.primary.name] ?? cfg.primary;
    if (cfg.fallback) cfg.fallback = opts.transports[cfg.fallback.name] ?? cfg.fallback;
  }
  const db = env.CONSUMER_DB!;
  if (!input.idempotencyKey || input.idempotencyKey.length > 200) throw new Error("bad_idempotency_key");
  const { rendered, version } = renderTemplate(input.template, input.params);
  const to = normaliseAddress(input.to);
  if (!to) throw new Error("invalid_recipient");
  const toHmac = await addressHmac(env, to);
  const now = Math.floor(Date.now() / 1000);
  let id: string = crypto.randomUUID();

  let claimed = await claimMessage(db, { id, idempotencyKey: input.idempotencyKey, template: input.template, version, toHmac, now });
  if (!claimed && opts.retryFailed) {
    const reclaimed = await reclaimFailedMessage(db, input.idempotencyKey);
    if (reclaimed) {
      id = reclaimed;
      claimed = true;
    }
  }
  if (!claimed) {
    const existing = await getMessageByKey(db, input.idempotencyKey);
    logMail({ template: input.template, id: existing?.id ?? "", transport: existing?.transport ?? null, status: "replayed", last_error_code: null });
    return { status: "replayed", messageId: existing?.id ?? "" };
  }

  // Outside D1, so a restored database (#80) does not send an order's mail a
  // second time. The key is hashed: it names an order.
  const marker = /^(order|support)_/.test(input.template) && input.template !== "order_lookup_code" ? `mail_sent:${await sha256Hex(input.idempotencyKey)}` : null;
  if (marker && (await env.RATE_LIMIT.get(marker).catch(() => null))) {
    await finishMessage(db, id, { status: "sent", transport: null, providerMessageId: null, attempts: 0, errorCode: "sent_before_restore", sentAt: now });
    logMail({ template: input.template, id, transport: null, status: "replayed", last_error_code: null });
    return { status: "replayed", messageId: id };
  }

  const finish = async (status: "sent" | "failed" | "suppressed", transport: string | null, providerId: string | null, attempts: number, errorCode: string | null) => {
    await finishMessage(db, id, { status, transport, providerMessageId: providerId, attempts, errorCode, sentAt: status === "sent" ? Math.floor(Date.now() / 1000) : null });
    logMail({ template: input.template, id, transport, status, last_error_code: errorCode });
  };

  if (await isSuppressed(db, toHmac)) {
    await finish("suppressed", null, null, 0, null);
    return { status: "suppressed", messageId: id };
  }
  if (cfg.allowedDomains && !cfg.allowedDomains.includes(to.slice(to.indexOf("@") + 1))) {
    await finish("failed", null, null, 0, "recipient_not_allowed");
    return { status: "failed", messageId: id };
  }

  const mail: OutgoingMail = {
    from: cfg.from,
    replyTo: cfg.replyTo,
    to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    idempotencyKey: input.idempotencyKey,
    template: input.template,
  };

  let attempts = 0;
  let lastCode: string | null = null;
  let lastTransport: string | null = null;
  const plan: MailTransport[] = [cfg.primary, cfg.primary];
  if (cfg.fallback) plan.push(cfg.fallback);
  for (const t of plan) {
    attempts += 1;
    lastTransport = t.name;
    try {
      const { providerMessageId } = await t.send(env, mail);
      await finish("sent", t.name, providerMessageId, attempts, null);
      if (marker) await env.RATE_LIMIT.put(marker, "1", { expirationTtl: SENT_MARKER_S }).catch(() => undefined); // the provider still dedupes on the key
      return { status: "sent", messageId: id };
    } catch (err) {
      const e = asTransportError(err);
      lastCode = e.code;
      if (e.permanent) break;
    }
  }
  await finish("failed", lastTransport, null, attempts, lastCode);
  return { status: "failed", messageId: id };
}
