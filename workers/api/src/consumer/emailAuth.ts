// Email code sign-in and guest upgrade (REL-103 #43).
//
//   POST /v1/auth/email/start   {email, turnstile_token?} → 202 {challenge_id, expires_in: 600, resend_after: 60}
//   POST /v1/auth/email/verify  {challenge_id, code}      → 200 {account:{id, kind:'member'}, upgraded, merged}
//   POST /v1/session/logout                                → 204
//
// start answers identically for known, unknown, suppressed and capped
// addresses: the same rows are written on every path and the mail is sent
// in waitUntil after the response. Throttles are per session and per IP
// prefix (429); the per-address cap is silent (202, no mail).
//
// The code is 6 digits from getRandomValues with rejection sampling and is
// stored only as HMAC-SHA-256(EMAIL_CODE_KEY, challenge_id ':' code).
// Attempts are counted before comparing (one conditional UPDATE); after
// the 5th wrong try the challenge is deleted (locked).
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
import { lookupLiveSession } from "./middleware";
import { readStrictJson, strictError } from "./body";
import {
  clearConsumerCookie,
  hashSessionToken,
  issueSessionCookie,
  nowSeconds,
  prepareSession,
  randomId,
  revokeSession,
} from "./session";
import { insertAccountStmt, insertSessionStmt, revokeSessionStmt } from "../db/consumer";
import { mergeGuestStatements } from "./merge";
import { emit } from "../analytics/emit";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const CODE_TTL_S = 600;
export const RESEND_AFTER_S = 60;
export const MAX_ATTEMPTS = 5;

// Run after a successful verify, inside waitUntil. REL-302 (#44)
// registers the consent-receipt mailer here.
export type SignInHook = (env: Env, info: { accountId: string; email: string; upgraded: boolean; merged: boolean }) => Promise<void>;
export const SIGN_IN_HOOKS: SignInHook[] = [];

const enc = new TextEncoder();

function codeKeyOk(env: Env): boolean {
  return typeof env.EMAIL_CODE_KEY === "string" && env.EMAIL_CODE_KEY.length >= 32;
}

export async function hmacHex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(data));
  let hex = "";
  for (const b of new Uint8Array(sig)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Uniform 6-digit code: reject draws above the largest multiple of 10^6.
export function generateCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return String(buf[0] % 1_000_000).padStart(6, "0");
  }
}

function retryAfter(c: Ctx, resetAt: number) {
  c.header("Retry-After", String(Math.max(1, resetAt - nowSeconds())));
  return c.json({ error: "rate_limited" }, 429);
}

export async function emailStartHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const env = c.env;
  if (!env.CONSUMER_DB) return c.json({ error: "consumer_unconfigured" }, 503);
  if (env.CONSUMER_EMAIL_SIGNIN === "0") return c.json({ error: "signin_unavailable" }, 503);
  if (!codeKeyOk(env)) return c.json({ error: "auth_unconfigured" }, 503);

  const body = await readStrictJson(c, ["email", "turnstile_token"]);
  if (!body.ok) return strictError(c, body);
  const email = typeof body.data.email === "string" ? normaliseAddress(body.data.email) : null;
  if (!email) return c.json({ error: "invalid_email" }, 400);

  const session = await lookupLiveSession(env, getCookie(c, CONSUMER_COOKIE));
  // A member may only ask for a code to their own address: that is the
  // re-verification DELETE /v1/account (REL-309 #77) requires. Any other
  // address while signed in is a 409, as before.
  if (session?.kind === "member") {
    const own = email
      ? await env.CONSUMER_DB!.prepare("SELECT 1 AS x FROM identities WHERE account_id = ? AND type = 'email' AND subject = ? AND verified_at IS NOT NULL")
          .bind(session.account_id, email)
          .first()
      : null;
    if (!own) return c.json({ error: "already_signed_in" }, 409);
  }

  const ip = c.req.header("cf-connecting-ip") ?? null;
  if (session) {
    const short = await checkRateLimit(env.RATE_LIMIT, { key: `email_start:s:${session.account_id}:60`, limit: 1, windowSeconds: 60 });
    if (!short.ok) return retryAfter(c, short.resetAt);
    const hour = await checkRateLimit(env.RATE_LIMIT, { key: `email_start:s:${session.account_id}:3600`, limit: 5, windowSeconds: 3600 });
    if (!hour.ok) return retryAfter(c, hour.resetAt);
  }
  const perIp = await checkRateLimit(env.RATE_LIMIT, { key: `email_start:ip:${ipPrefix(ip)}`, limit: 20, windowSeconds: 3600 });
  if (!perIp.ok) return retryAfter(c, perIp.resetAt);

  if (!session) {
    if (!turnstileConfigured(env)) return c.json({ error: "turnstile_unconfigured" }, 503);
    const v = await verifyTurnstile(env, body.data.turnstile_token, { action: "email_start", remoteIp: ip });
    if (!v.ok) return c.json({ error: v.code }, v.code === "turnstile_unconfigured" ? 503 : 403);
  }

  // Per-address cap: silent. Same database work either way.
  const addrKey = (await hmacHex(env.EMAIL_CODE_KEY!, `addr:${email}`)).slice(0, 32);
  const addrHour = await checkRateLimit(env.RATE_LIMIT, { key: `email_start:e:${addrKey}:3600`, limit: 5, windowSeconds: 3600 });
  const addrDay = addrHour.ok
    ? await checkRateLimit(env.RATE_LIMIT, { key: `email_start:e:${addrKey}:86400`, limit: 10, windowSeconds: 86400 })
    : { ok: false };
  const send = addrHour.ok && addrDay.ok;

  const challengeId = randomId(16);
  const code = generateCode();
  const now = nowSeconds();
  await env.CONSUMER_DB.prepare(
    `INSERT INTO email_challenges (id_hash, account_id, purpose, email_norm, code_hmac, created_at, expires_at)
     VALUES (?, ?, 'sign_in', ?, ?, ?, ?)`,
  )
    .bind(
      await hashSessionToken(challengeId),
      session?.account_id ?? null,
      email,
      await hmacHex(env.EMAIL_CODE_KEY!, `${challengeId}:${code}`),
      now,
      now + CODE_TTL_S,
    )
    .run();

  if (send) {
    c.executionCtx.waitUntil(
      sendMail(env, {
        template: "sign_in_code",
        to: email,
        params: { code, expires_minutes: CODE_TTL_S / 60 },
        idempotencyKey: `code:${challengeId}`,
      }).catch((err) => {
        logEvent("mail", { template: "sign_in_code", error_code: err instanceof MailMisconfigured ? `mail_misconfigured:${err.reason}` : "send_exception" }, "error");
      }),
    );
  }
  return c.json({ challenge_id: challengeId, expires_in: CODE_TTL_S, resend_after: RESEND_AFTER_S }, 202);
}

interface ChallengeRow {
  id_hash: string;
  account_id: string | null;
  email_norm: string;
  code_hmac: string;
  attempts: number;
  expires_at: number;
  consumed_at: number | null;
}

export async function emailVerifyHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const env = c.env;
  const db = env.CONSUMER_DB;
  if (!db) return c.json({ error: "consumer_unconfigured" }, 503);
  if (!codeKeyOk(env)) return c.json({ error: "auth_unconfigured" }, 503);

  const body = await readStrictJson(c, ["challenge_id", "code"]);
  if (!body.ok) return strictError(c, body);
  const { challenge_id } = body.data;
  const code = typeof body.data.code === "string" ? body.data.code.replace(/[\s-]/g, "") : "";
  if (typeof challenge_id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(challenge_id) || !/^[0-9]{6}$/.test(code)) {
    return c.json({ error: "invalid_code" }, 400);
  }
  const idHash = await hashSessionToken(challenge_id);
  const now = nowSeconds();
  const session = await lookupLiveSession(env, getCookie(c, CONSUMER_COOKIE));

  const row = await db.prepare("SELECT * FROM email_challenges WHERE id_hash = ?").bind(idHash).first<ChallengeRow>();
  if (!row || row.consumed_at !== null) return c.json({ error: "invalid_code" }, 400);
  // A challenge started by a guest can only be finished by that guest.
  if (row.account_id !== null && row.account_id !== session?.account_id) return c.json({ error: "invalid_code" }, 400);
  if (row.expires_at <= now) return c.json({ error: "code_expired" }, 410);

  // Count the attempt before comparing. Only a request that moved the
  // counter gets a comparison.
  const counted = await db
    .prepare(
      "UPDATE email_challenges SET attempts = attempts + 1 WHERE id_hash = ? AND consumed_at IS NULL AND attempts < ? AND expires_at > ?",
    )
    .bind(idHash, MAX_ATTEMPTS, now)
    .run();
  if ((counted.meta?.changes ?? 0) === 0) {
    const again = await db.prepare("SELECT attempts, expires_at FROM email_challenges WHERE id_hash = ?").bind(idHash).first<ChallengeRow>();
    if (!again) return c.json({ error: "invalid_code" }, 400);
    if (again.expires_at <= now) return c.json({ error: "code_expired" }, 410);
    return c.json({ error: "too_many_attempts" }, 429);
  }
  const attemptsNow = row.attempts + 1;

  const testCounters = (globalThis as { __gaTestCounters?: { hmacCompare: number } }).__gaTestCounters;
  if (testCounters) testCounters.hmacCompare += 1;
  const expected = await hmacHex(env.EMAIL_CODE_KEY!, `${challenge_id}:${code}`);
  if (!constantTimeEqual(expected, row.code_hmac)) {
    const fresh = await db.prepare("SELECT attempts FROM email_challenges WHERE id_hash = ?").bind(idHash).first<{ attempts: number }>();
    if ((fresh?.attempts ?? attemptsNow) >= MAX_ATTEMPTS) {
      await db.prepare("DELETE FROM email_challenges WHERE id_hash = ?").bind(idHash).run();
      return c.json({ error: "too_many_attempts" }, 429);
    }
    return c.json({ error: "invalid_code" }, 400);
  }

  // Correct code. Claim it (only one request can consume it).
  const claim = await db
    .prepare("DELETE FROM email_challenges WHERE id_hash = ? AND consumed_at IS NULL")
    .bind(idHash)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) return c.json({ error: "invalid_code" }, 400);

  const email = row.email_norm;
  // A deletion that stopped half way still holds this address until the daily
  // job finishes it. Signing in would open the account again, and a guest's
  // pieces would be merged into it and lost. Only the owner of the address
  // gets this far.
  const leaving = await db
    .prepare("SELECT 1 AS x FROM identities i JOIN accounts a ON a.id = i.account_id WHERE i.type = 'email' AND i.subject = ? AND a.deletion_state <> 'active'")
    .bind(email)
    .first();
  if (leaving) return c.json({ error: "deletion_in_progress" }, 409);
  const outcome = await completeSignIn(env, db, email, session ? { accountId: session.account_id, kind: session.kind, idHash: session.id_hash } : null, now);
  // A fresh code is the re-verification that DELETE /v1/account (REL-309
  // #77) asks of members: it is valid for 10 minutes on this session.
  await db.prepare("UPDATE sessions SET reauth_at = ? WHERE id_hash = ?").bind(now, outcome.session.idHash).run();
  issueSessionCookie(c, outcome.session);
  // #41: a guest became a member. Signing in to an existing account is not an upgrade.
  if (outcome.upgraded) emit(env, "account_upgraded", { method: "email_code" });
  for (const hook of SIGN_IN_HOOKS) {
    c.executionCtx.waitUntil(
      hook(env, { accountId: outcome.accountId, email, upgraded: outcome.upgraded, merged: outcome.merged }).catch(() => {}),
    );
  }
  return c.json({ account: { id: outcome.accountId, kind: "member" }, upgraded: outcome.upgraded, merged: outcome.merged });
}

async function completeSignIn(
  env: Env,
  db: D1Database,
  email: string,
  current: { accountId: string; kind: "guest" | "member"; idHash: string } | null,
  now: number,
) {
  const session = await prepareSession(env, "member", now);
  const existing = await db
    .prepare("SELECT account_id FROM identities WHERE type = 'email' AND subject = ?")
    .bind(email)
    .first<{ account_id: string }>();

  if (existing) {
    const memberId = existing.account_id;
    const stmts: D1PreparedStatement[] = [];
    let merged = false;
    if (current && current.accountId !== memberId && current.kind === "guest") {
      stmts.push(revokeSessionStmt(db, current.idHash, now));
      stmts.push(...mergeGuestStatements(db, current.accountId, memberId));
      merged = true;
    } else if (current) {
      stmts.push(revokeSessionStmt(db, current.idHash, now));
    }
    stmts.push(db.prepare("UPDATE identities SET verified_at = ? WHERE type = 'email' AND subject = ?").bind(now, email));
    stmts.push(insertSessionStmt(db, session.idHash, memberId, now, session.expiresAt));
    await db.batch(stmts);
    return { accountId: memberId, session, upgraded: false, merged };
  }

  if (current && current.kind === "guest") {
    // Upgrade in place: same account id, kind → member.
    try {
      await db.batch([
        db.prepare("INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (?, ?, 'email', ?, ?, ?)")
          .bind(randomId(16), current.accountId, email, now, now),
        db.prepare("UPDATE accounts SET kind = 'member', updated_at = ? WHERE id = ?").bind(now, current.accountId),
        revokeSessionStmt(db, current.idHash, now),
        insertSessionStmt(db, session.idHash, current.accountId, now, session.expiresAt),
      ]);
      return { accountId: current.accountId, session, upgraded: true, merged: false };
    } catch (err) {
      // Lost a race with another verify for the same address: retry as a
      // sign-in to the account that won.
      if (!/UNIQUE/i.test(String(err))) throw err;
      return completeSignIn(env, db, email, current, now);
    }
  }

  // No session (or a member session for another address): new member account.
  const accountId = randomId(16);
  try {
    const stmts: D1PreparedStatement[] = [
      insertAccountStmt(db, accountId, "member", now),
      db.prepare("INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (?, ?, 'email', ?, ?, ?)")
        .bind(randomId(16), accountId, email, now, now),
      insertSessionStmt(db, session.idHash, accountId, now, session.expiresAt),
    ];
    if (current) stmts.unshift(revokeSessionStmt(db, current.idHash, now));
    await db.batch(stmts);
  } catch (err) {
    if (!/UNIQUE/i.test(String(err))) throw err;
    return completeSignIn(env, db, email, current, now);
  }
  return { accountId, session, upgraded: false, merged: false };
}

export async function consumerLogoutHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const session = await lookupLiveSession(c.env, getCookie(c, CONSUMER_COOKIE));
  if (session) await revokeSession(c.env, session.id_hash);
  clearConsumerCookie(c);
  return c.body(null, 204);
}
