import { sign, verify } from "hono/jwt";
import type { JWTPayload } from "hono/utils/jwt/types";
import type { JwtPayload } from "../types";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const ALG = "HS256";

export async function issueSession(
  secret: string,
  uid: number,
  address: string,
): Promise<{ token: string; jti: string; exp: number }> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + SESSION_TTL_SECONDS;
  const jti = crypto.randomUUID();
  const payload: JWTPayload = {
    sub: address.toLowerCase(),
    uid,
    jti,
    iat: now,
    exp,
  };
  const token = await sign(payload, secret, ALG);
  return { token, jti, exp };
}

export async function verifySession(
  secret: string,
  token: string,
): Promise<JwtPayload | null> {
  try {
    const decoded = (await verify(token, secret, ALG)) as unknown as JwtPayload;
    if (typeof decoded.uid !== "number" || typeof decoded.sub !== "string") {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

type SessionEnv = { JWT_SECRET: string; JWT_SECRET_PREVIOUS?: string; SESSIONS: KVNamespace };

/**
 * Verify with JWT_SECRET, then with JWT_SECRET_PREVIOUS when set (REL-606
 * #97): rotating the secret moves the old value to _PREVIOUS so live
 * sessions survive until they expire (7 days), after which _PREVIOUS is
 * removed. New tokens are always signed with JWT_SECRET.
 */
export async function verifySessionRotating(env: SessionEnv, token: string): Promise<JwtPayload | null> {
  const current = await verifySession(env.JWT_SECRET, token);
  if (current) return current;
  if (env.JWT_SECRET_PREVIOUS && env.JWT_SECRET_PREVIOUS !== env.JWT_SECRET) {
    return verifySession(env.JWT_SECRET_PREVIOUS, token);
  }
  return null;
}

/** KV key written by POST /v1/auth/logout-all: every token for this user
 *  issued at or before the stored unix second is treated as revoked. */
export const revokedBeforeKey = (uid: number) => `revoked-before:${uid}`;

export type LiveSession = { ok: true; payload: JwtPayload } | { ok: false; error: "invalid_session" | "session_revoked" };

/** Signature (either secret), per-token revocation and per-user logout-all. */
export async function resolveLiveSession(env: SessionEnv, token: string): Promise<LiveSession> {
  const payload = await verifySessionRotating(env, token);
  if (!payload) return { ok: false, error: "invalid_session" };
  const [revoked, before] = await Promise.all([
    env.SESSIONS.get(`revoked:${payload.jti}`),
    env.SESSIONS.get(revokedBeforeKey(payload.uid)),
  ]);
  if (revoked) return { ok: false, error: "session_revoked" };
  if (before !== null && typeof payload.iat === "number" && payload.iat <= Number(before)) {
    return { ok: false, error: "session_revoked" };
  }
  return { ok: true, payload };
}
