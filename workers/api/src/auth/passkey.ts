/**
 * Consumer passkeys (REL-104 #88). Optional, member-only, never required:
 * the email code stays the recovery path.
 *
 *   POST   /v1/auth/passkey/register/options   member, Origin
 *   POST   /v1/auth/passkey/register/verify    member, Origin
 *   POST   /v1/auth/passkey/login/options      public, Origin, IP limit
 *   POST   /v1/auth/passkey/login/verify       public, __Host-ga_pk cookie
 *   GET    /v1/auth/passkeys                   member
 *   DELETE /v1/auth/passkeys/:id               member, Origin, code ≤ 10 min
 *
 * Challenges are single-use rows in auth_challenges (DELETE ... RETURNING)
 * bound to the session (register) or the challenge cookie (login). Every
 * login failure — unknown credential, bad signature, counter regression,
 * expired or reused challenge — answers the same 401 passkey_failed.
 * Never logged: challenge, attestation, assertion, public key, credential id.
 */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Env } from "../types";
import type { AuthVariables } from "./middleware";
import { CONSUMER_COOKIE, PASSKEY_CHALLENGE_COOKIE, PASSKEY_CHALLENGE_TTL_S, clearPasskeyChallengeCookie, setPasskeyChallengeCookie } from "../lib/cookies";
import { checkRateLimit } from "../lib/rateLimit";
import { ipPrefix } from "../lib/ipPrefix";
import { readStrictJson, strictError } from "../consumer/body";
import { lookupLiveSession } from "../consumer/middleware";
import { hashSessionToken, issueSessionCookie, nowSeconds, prepareSession, randomId } from "../consumer/session";
import { insertSessionStmt, revokeSessionStmt } from "../db/consumer";
import { mergeGuestStatements } from "../consumer/merge";
import { SIGN_IN_HOOKS } from "../consumer/emailAuth";
import { emit } from "../analytics/emit";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const PASSKEY_LIMIT = 10;
export const REGISTER_TTL_S = 300;
export const REAUTH_WINDOW_S = 600;
const MAX_BODY = 16 * 1024;

function rp(env: Env): { rpID: string; origins: string[] } | null {
  const rpID = env.WEBAUTHN_RP_ID?.trim();
  const origins = (env.WEBAUTHN_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return rpID && origins.length ? { rpID, origins } : null;
}

function closed(c: Ctx): Response | null {
  if (c.env.PASSKEYS_ENABLED !== "1") return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "no-store");
  if (!c.env.CONSUMER_DB || !rp(c.env)) return c.json({ error: "passkeys_unconfigured" }, 503);
  return null;
}

function b64urlDecodeJson(s: unknown): Record<string, unknown> | null {
  if (typeof s !== "string" || s.length > 4096) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
  } catch {
    return null;
  }
}

/** The challenge the browser signed, read from clientDataJSON. */
function challengeOf(response: unknown): string | null {
  const r = response as { response?: { clientDataJSON?: unknown } } | null;
  const cd = b64urlDecodeJson(r?.response?.clientDataJSON);
  return cd && typeof cd.challenge === "string" ? cd.challenge : null;
}

async function storeChallenge(env: Env, challenge: string, kind: "passkey_register" | "passkey_login", bindHash: string, ttl: number, userHandle: string | null = null) {
  const now = nowSeconds();
  await env.CONSUMER_DB!.batch([
    env.CONSUMER_DB!.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
    env.CONSUMER_DB!.prepare("INSERT INTO auth_challenges (id_hash, kind, session_id_hash, user_handle, expires_at) VALUES (?, ?, ?, ?, ?)").bind(await hashSessionToken(challenge), kind, bindHash, userHandle, now + ttl),
  ]);
}

/** Single use: the row goes whether or not verification then succeeds. */
async function consumeChallenge(env: Env, challenge: string | null, kind: string, bindHash: string | null): Promise<{ user_handle: string | null } | null> {
  if (!challenge || !bindHash) return null;
  return env.CONSUMER_DB!.prepare("DELETE FROM auth_challenges WHERE id_hash = ? AND kind = ? AND session_id_hash = ? AND expires_at > ? RETURNING user_handle")
    .bind(await hashSessionToken(challenge), kind, bindHash, nowSeconds())
    .first<{ user_handle: string | null }>();
}

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));

function memberOnly(c: Ctx): Response | null {
  const consumer = c.get("consumer")!;
  return consumer.kind === "member" ? null : c.json({ error: "member_required" }, 403);
}

// ── registration ──────────────────────────────────────────────────────────

export async function registerOptionsHandler(c: Ctx) {
  const shut = closed(c) ?? memberOnly(c);
  if (shut) return shut;
  const env = c.env;
  const { rpID } = rp(env)!;
  const consumer = c.get("consumer")!;
  const limit = await checkRateLimit(env.RATE_LIMIT, { key: `passkey_reg:${consumer.accountId}`, limit: 20, windowSeconds: 3600 });
  if (!limit.ok) return c.json({ error: "rate_limited" }, 429);
  const db = env.CONSUMER_DB!;
  const creds = (await db.prepare("SELECT i.subject AS id, p.transports, p.webauthn_user_id FROM passkey_credentials p JOIN identities i ON i.id = p.identity_id WHERE p.account_id = ?").bind(consumer.accountId).all<{ id: string; transports: string | null; webauthn_user_id: string }>()).results ?? [];
  const email = await db.prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY created_at LIMIT 1").bind(consumer.accountId).first<{ subject: string }>();
  const userId = creds[0]?.webauthn_user_id ?? randomId(16);
  const options = await generateRegistrationOptions({
    rpName: "GeneratedArt",
    rpID,
    userName: email?.subject ?? "GeneratedArt member",
    userID: fromB64url(userId),
    attestationType: "none",
    excludeCredentials: creds.map((x) => ({ id: x.id, transports: x.transports ? (JSON.parse(x.transports) as any) : undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    supportedAlgorithmIDs: [-7, -257],
  });
  await storeChallenge(env, options.challenge, "passkey_register", consumer.sessionHash, REGISTER_TTL_S, userId);
  return c.json(options);
}

export async function registerVerifyHandler(c: Ctx) {
  const shut = closed(c) ?? memberOnly(c);
  if (shut) return shut;
  const env = c.env;
  const { rpID, origins } = rp(env)!;
  const consumer = c.get("consumer")!;
  const db = env.CONSUMER_DB!;
  const body = await readStrictJson(c, ["response", "label"], MAX_BODY);
  if (!body.ok) return strictError(c, body);
  const label = typeof body.data.label === "string" ? body.data.label.trim().slice(0, 60) : null;
  const challenge = challengeOf(body.data.response);
  const claimed = await consumeChallenge(env, challenge, "passkey_register", consumer.sessionHash);
  if (!claimed) return c.json({ error: "challenge_expired" }, 400);

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.data.response as any,
      expectedChallenge: challenge!,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch {
    return c.json({ error: "verification_failed" }, 400);
  }
  if (!verification.verified) return c.json({ error: "verification_failed" }, 400);
  const info = verification.registrationInfo;

  const count = await db.prepare("SELECT COUNT(*) AS n, MIN(webauthn_user_id) AS uid FROM passkey_credentials WHERE account_id = ?").bind(consumer.accountId).first<{ n: number; uid: string | null }>();
  if ((count?.n ?? 0) >= PASSKEY_LIMIT) return c.json({ error: "passkey_limit" }, 409);

  const now = nowSeconds();
  const identityId = `idn_${randomId(12)}`;
  const id = `pk_${randomId(12)}`;
  const transports = (body.data.response as { response?: { transports?: unknown } })?.response?.transports;
  try {
    await db.batch([
      db.prepare("INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (?, ?, 'passkey', ?, ?, ?)").bind(identityId, consumer.accountId, info.credential.id, now, now),
      db
        .prepare(
          `INSERT INTO passkey_credentials (id, account_id, identity_id, public_key, webauthn_user_id, counter, device_type, backed_up, transports, label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          consumer.accountId,
          identityId,
          info.credential.publicKey,
          count?.uid ?? claimed.user_handle ?? randomId(16),
          info.credential.counter,
          info.credentialDeviceType,
          info.credentialBackedUp ? 1 : 0,
          Array.isArray(transports) ? JSON.stringify(transports.filter((t) => typeof t === "string").slice(0, 8)) : null,
          label,
          now,
        ),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String((err as Error)?.message))) return c.json({ error: "credential_exists" }, 409);
    throw err;
  }
  // #41, #88: the account's first passkey. A further device is not an upgrade.
  if ((count?.n ?? 0) === 0) emit(env, "account_upgraded", { method: "passkey" });
  return c.json({ id, label, device_type: info.credentialDeviceType, backed_up: info.credentialBackedUp, created_at: now }, 201);
}

// ── login ─────────────────────────────────────────────────────────────────

export async function loginOptionsHandler(c: Ctx) {
  const shut = closed(c);
  if (shut) return shut;
  const env = c.env;
  const ip = c.req.header("cf-connecting-ip") ?? null;
  const limit = await checkRateLimit(env.RATE_LIMIT, { key: `passkey_login:ip:${ipPrefix(ip)}`, limit: 30, windowSeconds: 600 });
  if (!limit.ok) return c.json({ error: "rate_limited" }, 429);
  const { rpID } = rp(env)!;
  // Empty allowCredentials: the same response for every visitor.
  const options = await generateAuthenticationOptions({ rpID, allowCredentials: [], userVerification: "preferred" });
  const binding = randomId(24);
  await storeChallenge(env, options.challenge, "passkey_login", await hashSessionToken(binding), PASSKEY_CHALLENGE_TTL_S);
  setPasskeyChallengeCookie(c, binding);
  return c.json(options);
}

export async function loginVerifyHandler(c: Ctx) {
  const shut = closed(c);
  if (shut) return shut;
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const { rpID, origins } = rp(env)!;
  const failed = () => {
    clearPasskeyChallengeCookie(c);
    return c.json({ error: "passkey_failed" }, 401);
  };
  const ip = c.req.header("cf-connecting-ip") ?? null;
  const limit = await checkRateLimit(env.RATE_LIMIT, { key: `passkey_verify:ip:${ipPrefix(ip)}`, limit: 30, windowSeconds: 600 });
  if (!limit.ok) return c.json({ error: "rate_limited" }, 429);
  const body = await readStrictJson(c, ["response"], MAX_BODY);
  if (!body.ok) return failed();
  const binding = getCookie(c, PASSKEY_CHALLENGE_COOKIE);
  const challenge = challengeOf(body.data.response);
  if (!(await consumeChallenge(env, challenge, "passkey_login", binding ? await hashSessionToken(binding) : null))) return failed();

  const credId = (body.data.response as { id?: unknown })?.id;
  if (typeof credId !== "string" || credId.length > 1024) return failed();
  const row = await db
    .prepare(
      `SELECT p.id, p.account_id, p.public_key, p.counter, p.transports, a.kind
       FROM identities i JOIN passkey_credentials p ON p.identity_id = i.id JOIN accounts a ON a.id = p.account_id
       WHERE i.type = 'passkey' AND i.subject = ? AND a.deletion_state = 'active'`,
    )
    .bind(credId)
    .first<{ id: string; account_id: string; public_key: ArrayBuffer | Uint8Array; counter: number; transports: string | null; kind: string }>();
  if (!row) return failed();

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.data.response as any,
      expectedChallenge: challenge!,
      expectedOrigin: origins,
      expectedRPID: rpID,
      credential: { id: credId, publicKey: new Uint8Array(row.public_key as ArrayBuffer), counter: row.counter },
      requireUserVerification: false,
    });
  } catch {
    return failed();
  }
  if (!verification.verified) return failed();

  const now = nowSeconds();
  const memberId = row.account_id;
  const current = await lookupLiveSession(env, getCookie(c, CONSUMER_COOKIE));
  const session = await prepareSession(env, "member", now);
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE passkey_credentials SET counter = ?, last_used_at = ? WHERE id = ?").bind(verification.authenticationInfo.newCounter, now, row.id),
  ];
  let merged = false;
  if (current) {
    stmts.push(revokeSessionStmt(db, current.id_hash, now));
    if (current.kind === "guest" && current.account_id !== memberId) {
      stmts.push(...mergeGuestStatements(db, current.account_id, memberId));
      merged = true;
    }
  }
  stmts.push(insertSessionStmt(db, session.idHash, memberId, now, session.expiresAt));
  await db.batch(stmts);
  clearPasskeyChallengeCookie(c);
  issueSessionCookie(c, session);

  const email = await db.prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY created_at LIMIT 1").bind(memberId).first<{ subject: string }>();
  if (email) {
    for (const hook of SIGN_IN_HOOKS) c.executionCtx.waitUntil(hook(env, { accountId: memberId, email: email.subject, upgraded: false, merged }).catch(() => {}));
  }
  return c.json({ account: { id: memberId, kind: "member" } });
}

// ── list / remove ─────────────────────────────────────────────────────────

export async function listPasskeysHandler(c: Ctx) {
  const shut = closed(c) ?? memberOnly(c);
  if (shut) return shut;
  const rows = (
    await c.env.CONSUMER_DB!.prepare("SELECT id, label, device_type, backed_up, created_at, last_used_at FROM passkey_credentials WHERE account_id = ? ORDER BY created_at").bind(c.get("consumer")!.accountId).all<{
      id: string;
      label: string | null;
      device_type: string | null;
      backed_up: number | null;
      created_at: number;
      last_used_at: number | null;
    }>()
  ).results ?? [];
  return c.json({ passkeys: rows.map((r) => ({ ...r, backed_up: r.backed_up === 1 })) });
}

export async function deletePasskeyHandler(c: Ctx) {
  const shut = closed(c) ?? memberOnly(c);
  if (shut) return shut;
  const env = c.env;
  const consumer = c.get("consumer")!;
  const s = await env.CONSUMER_DB!.prepare("SELECT reauth_at FROM sessions WHERE id_hash = ?").bind(consumer.sessionHash).first<{ reauth_at: number | null }>();
  if (!s?.reauth_at || s.reauth_at < nowSeconds() - REAUTH_WINDOW_S) return c.json({ error: "reauth_required" }, 403);
  const id = c.req.param("id");
  const row = await env.CONSUMER_DB!.prepare("SELECT identity_id FROM passkey_credentials WHERE id = ? AND account_id = ?").bind(id, consumer.accountId).first<{ identity_id: string }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  // Deleting the identity cascades to the credential row.
  await env.CONSUMER_DB!.prepare("DELETE FROM identities WHERE id = ? AND account_id = ?").bind(row.identity_id, consumer.accountId).run();
  return c.body(null, 204);
}
