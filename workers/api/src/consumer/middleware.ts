// Consumer guards (REL-101 #32).
//
//   requireConsumer      reads only `__Host-ga_c`; never the maker
//                        `ga_session` JWT. 401 unauthenticated / 401
//                        session_expired (cookie cleared) / 503
//                        consumer_unconfigured.
//   requireMember        403 member_required for a guest session.
//   requireAllowedOrigin POST, PATCH, PUT and DELETE must carry an Origin
//                        listed in ALLOWED_ORIGINS (403 origin_forbidden)
//                        and, when a body is sent, Content-Type
//                        application/json (415 unsupported_media_type).
//
// Maker routes keep `requireAuth` unchanged, so a consumer cookie alone
// gets 401 there and a maker cookie alone gets 401 here.

import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { CONSUMER_COOKIE } from "../lib/cookies";
import { findSession, touchSession } from "../db/consumer";
import {
  clearConsumerCookie,
  hashSessionToken,
  isWellFormedToken,
  nowSeconds,
  sessionTtl,
  SESSION_TOUCH_INTERVAL_S,
} from "./session";
import { setConsumerCookie } from "../lib/cookies";

type Ctx = { Bindings: Env; Variables: AuthVariables };

export const STATE_CHANGING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function isAllowedOrigin(env: Env, origin: string | undefined | null): boolean {
  if (!origin || origin === "null") return false;
  return allowedOrigins(env).includes(origin);
}

function hasBody(headers: Headers): boolean {
  const len = headers.get("content-length");
  if (len !== null) return Number(len) > 0;
  return headers.has("transfer-encoding");
}

/**
 * The one route that takes an image as its body (#85). Its bytes are checked
 * by the handler; a type a plain form can send still answers 415.
 */
export function acceptsBody(path: string, contentType: string): boolean {
  return contentType === "application/json" || (path === "/v1/support/uploads" && /^image\/[a-z0-9.+-]+$/.test(contentType));
}

export const requireAllowedOrigin: MiddlewareHandler<Ctx> = async (c, next) => {
  if (STATE_CHANGING_METHODS.has(c.req.method)) {
    if (!isAllowedOrigin(c.env, c.req.header("origin"))) {
      return c.json({ error: "origin_forbidden" }, 403);
    }
    if (hasBody(c.req.raw.headers)) {
      const ct = (c.req.header("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!acceptsBody(c.req.path, ct)) {
        return c.json({ error: "unsupported_media_type" }, 415);
      }
    }
  }
  await next();
};

// Looks up a live session for a cookie value without side effects.
// Used by routes that behave differently when a session is presented
// (POST /v1/session/guest, POST /v1/auth/email/start).
export async function lookupLiveSession(env: Env, token: string | undefined) {
  if (!env.CONSUMER_DB || !isWellFormedToken(token)) return null;
  const idHash = await hashSessionToken(token);
  const row = await findSession(env.CONSUMER_DB, idHash);
  if (!row || row.revoked_at !== null || row.expires_at <= nowSeconds()) return null;
  return row;
}

export const requireConsumer: MiddlewareHandler<Ctx> = async (c, next) => {
  const db = c.env.CONSUMER_DB;
  if (!db) {
    return c.json({ error: "consumer_unconfigured" }, 503);
  }
  const token = getCookie(c, CONSUMER_COOKIE);
  if (!token) {
    return c.json({ error: "unauthenticated" }, 401);
  }
  const expired = () => {
    clearConsumerCookie(c);
    c.header("Cache-Control", "no-store");
    return c.json({ error: "session_expired" }, 401);
  };
  if (!isWellFormedToken(token)) return expired();

  const idHash = await hashSessionToken(token);
  const row = await findSession(db, idHash);
  const now = nowSeconds();
  if (!row || row.revoked_at !== null || row.expires_at <= now) {
    return expired();
  }

  c.set("consumer", {
    accountId: row.account_id,
    kind: row.kind,
    sessionHash: idHash,
    expiresAt: row.expires_at,
  });

  // Sliding lifetime, written at most once per hour per session.
  if (now - row.last_seen_at >= SESSION_TOUCH_INTERVAL_S) {
    const ttl = sessionTtl(c.env, row.kind);
    const expiresAt = now + ttl;
    await touchSession(db, idHash, now, expiresAt);
    c.set("consumer", {
      accountId: row.account_id,
      kind: row.kind,
      sessionHash: idHash,
      expiresAt,
    });
    await next();
    // Refresh the browser's Max-Age unless the handler replaced or
    // cleared the cookie itself (rotation, sign-out).
    if (!c.res.headers.get("set-cookie")?.includes(`${CONSUMER_COOKIE}=`)) {
      setConsumerCookie(c, token, ttl);
    }
    return;
  }
  await next();
};

export const requireMember: MiddlewareHandler<Ctx> = async (c, next) => {
  const consumer = c.get("consumer");
  if (!consumer) {
    return c.json({ error: "unauthenticated" }, 401);
  }
  if (consumer.kind !== "member") {
    return c.json({ error: "member_required" }, 403);
  }
  await next();
};
