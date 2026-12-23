/**
 * The consumer surface of the API (REL-607a, #39; shared with REL-510a, #40).
 *
 * Responses under these prefixes may carry or be caused by a consumer's
 * personal data, so they get `Referrer-Policy: no-referrer` and
 * `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store` when the
 * request carried the consumer cookie. Maker routes are untouched.
 *
 * `src/consumer/routes.ts` extends this list for the log rules (#40).
 */
import type { MiddlewareHandler } from "hono";

export const CONSUMER_API_PREFIXES = [
  "/v1/session",
  "/v1/drafts",
  "/v1/auth/email",
  "/v1/consents",
  "/v1/pieces",
  "/v1/quotes",
  "/v1/orders",
  "/v1/connect",
  "/v1/account",
  "/v1/events",
] as const;

/** Consumer session cookie (REL-101, #32). */
export const CONSUMER_COOKIE = "__Host-ga_c";

export function isConsumerApiPath(path: string): boolean {
  return CONSUMER_API_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

function hasCookie(header: string | undefined, name: string): boolean {
  if (!header) return false;
  return header.split(";").some((part) => part.trim().startsWith(name + "="));
}

export const consumerHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  if (!isConsumerApiPath(new URL(c.req.url).pathname)) return;
  c.res.headers.set("Referrer-Policy", "no-referrer");
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  if (hasCookie(c.req.header("cookie"), CONSUMER_COOKIE)) {
    // A handler's own no-store policy (e.g. "private, no-store" on piece
    // previews) stands; anything weaker is replaced.
    const own = c.res.headers.get("Cache-Control") || "";
    if (!/\bno-store\b/i.test(own)) c.res.headers.set("Cache-Control", "private, no-store");
  }
};
