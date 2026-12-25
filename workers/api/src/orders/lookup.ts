/**
 * Order lookup without an account (REL-105 #78).
 *
 *   POST /v1/orders/lookup         {order_number, email, turnstile_token}
 *        → always 202 {status:'sent_if_match', lookup_id}
 *   POST /v1/orders/lookup/verify  {lookup_id, code}
 *        → 200 {ok:true, order:{id}} + order-scoped grant on the consumer session
 *        → 400 invalid_or_expired (wrong, expired, unknown, no match: one body)
 *        → 429 locked after 5 tries
 *
 * Uniformity: a match and a non-match do the same work — directory read,
 * two HMACs, one INSERT, one waitUntil'd mail step (the real transport on
 * a match, a no-op on a non-match) — and return the same status, keys and
 * headers. Over a per-order or per-address cap the answer is still 202 and
 * no mail goes. Only the per-IP KV throttle answers 429. Nothing in a log
 * line names the address, order number, code or lookup id.
 */
import { logEvent } from "../lib/log";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { CONSUMER_COOKIE } from "../lib/cookies";
import { checkRateLimit } from "../lib/rateLimit";
import { ipPrefix } from "../lib/ipPrefix";
import { verifyTurnstile, turnstileConfigured } from "../lib/turnstile";
import { normaliseAddress, sendMail, MailMisconfigured } from "../mail";
import { lookupLiveSession } from "../consumer/middleware";
import { readStrictJson, strictError } from "../consumer/body";
import { hmacHex, constantTimeEqual, generateCode } from "../consumer/emailAuth";
import { createAccountWithSession, hashSessionToken, issueSessionCookie, nowSeconds, randomId } from "../consumer/session";
import { normaliseOrderNumber } from "./mask";
import { orderSeams } from "./seams";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const LOOKUP_TTL_S = 600;
export const LOOKUP_MAX_ATTEMPTS = 5;
export const LOOKUP_LIMITS = { perIp: { limit: 5, windowSeconds: 600 }, perOrderHour: 3, perEmailHour: 3 };

function gate(c: Ctx): Response | null {
  if (c.env.ORDER_LOOKUP_ENABLED !== "1") return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "no-store");
  if (!c.env.CONSUMER_DB || !c.env.EMAIL_CODE_KEY || c.env.EMAIL_CODE_KEY.length < 32 || !turnstileConfigured(c.env) || !orderSeams()) {
    return c.json({ error: "order_lookup_unavailable" }, 503);
  }
  return null;
}

export async function orderLookupStartHandler(c: Ctx) {
  const closed = gate(c);
  if (closed) return closed;
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const seams = orderSeams()!;

  const body = await readStrictJson(c, ["order_number", "email", "turnstile_token"]);
  if (!body.ok) return body.status === 413 ? strictError(c, body) : c.json({ error: "invalid_input" }, 400);
  const number = normaliseOrderNumber(body.data.order_number);
  const email = typeof body.data.email === "string" ? normaliseAddress(body.data.email) : null;
  if (!number || !email) return c.json({ error: "invalid_input" }, 400);

  const ip = c.req.header("cf-connecting-ip") ?? null;
  const perIp = await checkRateLimit(env.RATE_LIMIT, { key: `order_lookup:ip:${ipPrefix(ip)}`, ...LOOKUP_LIMITS.perIp });
  if (!perIp.ok) {
    c.header("Retry-After", String(Math.max(1, perIp.resetAt - nowSeconds())));
    return c.json({ error: "rate_limited" }, 429);
  }
  const ts = await verifyTurnstile(env, body.data.turnstile_token, { action: "order_lookup", remoteIp: ip });
  if (!ts.ok) return c.json({ error: "turnstile_failed" }, 403);

  const now = nowSeconds();
  const key = env.EMAIL_CODE_KEY!;
  const emailHmac = await hmacHex(key, `order_lookup:addr:${email}`);
  const order = await seams.directory.findByNumber(env, number);
  // Compare HMACs, not strings, so the match test costs the same either way.
  const theirs = await hmacHex(key, `order_lookup:addr:${order?.emailNorm ?? "\u0000none"}`);
  const pairMatches = order !== null && constantTimeEqual(theirs, emailHmac);

  const hourAgo = now - 3600;
  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM order_lookups WHERE email_hmac = ?1 AND created_at > ?2) AS by_email,
         (SELECT COUNT(*) FROM order_lookups WHERE order_id = ?3 AND created_at > ?2) AS by_order`,
    )
    .bind(emailHmac, hourAgo, pairMatches ? order!.orderId : "\u0000none")
    .first<{ by_email: number; by_order: number }>();
  const underCaps = (counts?.by_email ?? 0) < LOOKUP_LIMITS.perEmailHour && (counts?.by_order ?? 0) < LOOKUP_LIMITS.perOrderHour;
  const send = pairMatches && underCaps;

  const lookupId = randomId(16);
  const code = generateCode();
  const codeHmac = await hmacHex(key, `order_lookup:${lookupId}:${code}`);
  await db
    .prepare(
      `INSERT INTO order_lookups (id_hash, order_id, email_hmac, code_hmac, created_at, expires_at, ip_trunc)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(await hashSessionToken(lookupId), send ? order!.orderId : null, emailHmac, send ? codeHmac : null, now, now + LOOKUP_TTL_S, ipPrefix(ip))
    .run();

  c.executionCtx.waitUntil(
    send
      ? sendMail(env, { template: "order_lookup_code", to: email, params: { code, expires_minutes: LOOKUP_TTL_S / 60 }, idempotencyKey: `order_lookup:${lookupId}` })
          .then(() => undefined)
          .catch((err) => {
            logEvent("mail", { template: "order_lookup_code", error_code: err instanceof MailMisconfigured ? `mail_misconfigured:${err.reason}` : "send_exception" }, "error");
          })
      : Promise.resolve(),
  );
  return c.json({ status: "sent_if_match", lookup_id: lookupId }, 202);
}

export async function orderLookupVerifyHandler(c: Ctx) {
  const closed = gate(c);
  if (closed) return closed;
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const invalid = () => c.json({ error: "invalid_or_expired" }, 400);

  const body = await readStrictJson(c, ["lookup_id", "code"]);
  if (!body.ok) return body.status === 413 ? strictError(c, body) : invalid();
  const lookupId = body.data.lookup_id;
  const code = typeof body.data.code === "string" ? body.data.code.replace(/[\s-]/g, "") : "";
  if (typeof lookupId !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(lookupId) || !/^\d{6}$/.test(code)) return invalid();

  const idHash = await hashSessionToken(lookupId);
  const now = nowSeconds();
  // Count first; only a request that moved the counter gets a comparison.
  const counted = await db
    .prepare("UPDATE order_lookups SET attempts = attempts + 1 WHERE id_hash = ? AND consumed_at IS NULL AND attempts < ? AND expires_at > ?")
    .bind(idHash, LOOKUP_MAX_ATTEMPTS, now)
    .run();
  const row = await db.prepare("SELECT order_id, code_hmac, attempts, expires_at, consumed_at FROM order_lookups WHERE id_hash = ?").bind(idHash).first<{
    order_id: string | null;
    code_hmac: string | null;
    attempts: number;
    expires_at: number;
    consumed_at: number | null;
  }>();
  if ((counted.meta?.changes ?? 0) === 0) {
    if (row && row.consumed_at === null && row.expires_at > now && row.attempts >= LOOKUP_MAX_ATTEMPTS) return c.json({ error: "locked" }, 429);
    return invalid();
  }
  const expected = await hmacHex(env.EMAIL_CODE_KEY!, `order_lookup:${lookupId}:${code}`);
  const ok = row !== null && row.code_hmac !== null && row.order_id !== null && constantTimeEqual(expected, row.code_hmac);
  if (!ok) return row && row.attempts >= LOOKUP_MAX_ATTEMPTS ? c.json({ error: "locked" }, 429) : invalid();

  const claim = await db.prepare("UPDATE order_lookups SET consumed_at = ? WHERE id_hash = ? AND consumed_at IS NULL").bind(now, idHash).run();
  if ((claim.meta?.changes ?? 0) === 0) return invalid();

  // Attach the grant to the current consumer session, creating a guest if
  // there is none. A member keeps their account; nothing is merged.
  let accountId: string;
  const session = await lookupLiveSession(env, getCookie(c, CONSUMER_COOKIE));
  if (session) {
    accountId = session.account_id;
  } else {
    const created = await createAccountWithSession(env, "guest", now);
    accountId = created.accountId;
    issueSessionCookie(c, created.session);
  }
  await orderSeams()!.grants.attach(env, { accountId, orderId: row!.order_id!, source: "lookup", now });
  return c.json({ ok: true, order: { id: row!.order_id! } });
}
