// POST /v1/session/guest (REL-102 #42).
//
// Creates a guest account and session after Turnstile. A request that
// already carries a live consumer cookie gets 200 with that account and
// creates nothing. Never writes the maker database, so no token grant.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { CONSUMER_COOKIE } from "../lib/cookies";
import { checkRateLimit } from "../lib/rateLimit";
import { ipPrefix } from "../lib/ipPrefix";
import { verifyTurnstile, turnstileConfigured } from "../lib/turnstile";
import { createAccountWithSession, issueSessionCookie } from "./session";
import { lookupLiveSession } from "./middleware";
import { readStrictJson, strictError } from "./body";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const GUEST_RATE_LIMIT = { limit: 10, windowSeconds: 3600 };

export function guestEnabled(env: Env): boolean {
  return env.CONSUMER_GUEST_ENABLED !== "0";
}

export async function createGuestSessionHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  if (!c.env.CONSUMER_DB) return c.json({ error: "consumer_unconfigured" }, 503);
  if (!guestEnabled(c.env)) return c.json({ error: "guest_unavailable" }, 503);

  const existing = await lookupLiveSession(c.env, getCookie(c, CONSUMER_COOKIE));
  if (existing) {
    return c.json(
      { account: { id: existing.account_id, kind: existing.kind }, session: { expires_at: existing.expires_at } },
      200,
    );
  }

  const body = await readStrictJson(c, ["turnstile_token"]);
  if (!body.ok) return strictError(c, body);
  if (typeof body.data.turnstile_token !== "string") return c.json({ error: "invalid_body" }, 400);

  if (!turnstileConfigured(c.env)) return c.json({ error: "turnstile_unconfigured" }, 503);

  const ip = c.req.header("cf-connecting-ip") ?? null;
  const rl = await checkRateLimit(c.env.RATE_LIMIT, {
    key: `guest:${ipPrefix(ip)}`,
    ...GUEST_RATE_LIMIT,
  });
  if (!rl.ok) {
    c.header("Retry-After", String(Math.max(1, rl.resetAt - Math.floor(Date.now() / 1000))));
    return c.json({ error: "rate_limited" }, 429);
  }

  const verdict = await verifyTurnstile(c.env, body.data.turnstile_token, { action: "guest_session", remoteIp: ip });
  if (!verdict.ok) return c.json({ error: verdict.code }, verdict.code === "turnstile_unconfigured" ? 503 : 403);

  const { accountId, session } = await createAccountWithSession(c.env, "guest");
  issueSessionCookie(c, session);
  return c.json({ account: { id: accountId, kind: "guest" }, session: { expires_at: session.expiresAt } }, 201);
}
