// Per-route throttles (REL-606 #97). Uses the non-atomic KV limiter in
// rateLimit.ts, so these are throttles, not quotas. The numbers are
// proposals: the owner sets the final per-route limits (issue #97).
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { checkRateLimit } from "./rateLimit";
import { SESSION_COOKIE } from "./cookies";
import { verifySessionRotating } from "../auth/jwt";

type Ctx = { Bindings: Env; Variables: AuthVariables };

export const ROUTE_LIMITS = {
  search: { limit: 100, windowSeconds: 60 },
  explore: { limit: 120, windowSeconds: 60 },
  og: { limit: 120, windowSeconds: 60 },
  feed: { limit: 60, windowSeconds: 60 },
  capture: { limit: 300, windowSeconds: 60 },
  mint_prepare: { limit: 30, windowSeconds: 60 },
  mint_confirm: { limit: 30, windowSeconds: 60 },
  freeze: { limit: 10, windowSeconds: 3600 },
  retry_pin: { limit: 10, windowSeconds: 3600 }, // each call rebuilds from GitHub and pins again
} as const;

/** Throttles only: these still answer when KV cannot count. The rest pin or mint, which costs money. */
const ALLOW_UNCOUNTED: ReadonlySet<RouteLimitName> = new Set(["search", "explore", "og", "feed", "capture"]);

export type RouteLimitName = keyof typeof ROUTE_LIMITS;

function clientIp(c: { req: { header(n: string): string | undefined } }): string {
  return c.req.header("cf-connecting-ip") || (c.req.header("x-forwarded-for") || "").split(",")[0]!.trim() || "unknown";
}

/** Keyed by the signed-in maker's uid when there is one, else by IP. */
export function routeRateLimit(name: RouteLimitName): MiddlewareHandler<Ctx> {
  const { limit, windowSeconds } = ROUTE_LIMITS[name];
  const onStoreError = ALLOW_UNCOUNTED.has(name) ? "allow" : "refuse";
  return async (c, next) => {
    let who = `ip:${clientIp(c)}`;
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const p = await verifySessionRotating(c.env, token);
      if (p) who = `u:${p.uid}`;
    }
    const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `route:${name}:${who}`, limit, windowSeconds, onStoreError });
    if (!rl.ok) {
      c.header("retry-after", String(Math.max(1, rl.resetAt - Math.floor(Date.now() / 1000))));
      return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);
    }
    return next();
  };
}
