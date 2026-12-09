import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE } from "../lib/cookies";
import { verifySession } from "./jwt";
import type { Env, JwtPayload } from "../types";

// Set by `requireConsumer` (src/consumer/middleware.ts) from the
// `__Host-ga_c` cookie only. Never set by `requireAuth`, which keeps
// reading only `ga_session`.
export type ConsumerContext = {
  accountId: string;
  kind: "guest" | "member";
  sessionHash: string;
  expiresAt: number;
};

export type AuthVariables = {
  user: JwtPayload;
  // Stamped by accessMiddleware on every request, authed or not.
  requestId: string;
  consumer?: ConsumerContext;
};

export const requireAuth: MiddlewareHandler<{
  Bindings: Env;
  Variables: AuthVariables;
}> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) {
    return c.json({ error: "unauthenticated" }, 401);
  }
  const payload = await verifySession(c.env.JWT_SECRET, token);
  if (!payload) {
    return c.json({ error: "invalid_session" }, 401);
  }
  const revoked = await c.env.SESSIONS.get(`revoked:${payload.jti}`);
  if (revoked) {
    return c.json({ error: "session_revoked" }, 401);
  }
  c.set("user", payload);
  await next();
};

export function getAuthUser(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
): JwtPayload {
  return c.get("user");
}
