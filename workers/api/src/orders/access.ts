// requireOrderAccess (REL-405 #65). Read access to one order comes from:
//   1. a consumer session (`__Host-ga_c`) whose account owns the order;
//   2. the order-access cookie `__Host-ga_o`, bound to exactly that order; or
//   3. a consumer session whose account holds an unexpired order grant.
// The order-access cookie is never a consumer session: every
// state-changing consumer route uses requireConsumer and refuses it.
// The owner comes first: opening the link in one's own mail must not take
// away the cancel, address and artwork that the owner has when signed in.
// An unknown order and another person's order give the same 404.

import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { CONSUMER_COOKIE, ORDER_ACCESS_COOKIE } from "../lib/cookies";
import { findSession } from "../db/consumer";
import { hashSessionToken, isWellFormedToken } from "../consumer/session";
import { sha256Hex } from "./links";

export type OrderAccess = { orderId: string; via: "owner" | "grant" | "link"; accountId: string | null };
export type OrderAccessVariables = AuthVariables & { orderAccess: OrderAccess };

const NOT_FOUND = { error: "not_found" };
const NO_STORE = { "Cache-Control": "no-store" };
const ORDER_ID_RE = /^ord_[0-9a-f]{32}$/;
const COOKIE_RE = /^[A-Za-z0-9_-]{43}$/;

export async function resolveOrderAccess(env: Env, cookies: { order?: string; consumer?: string }, orderId: string): Promise<OrderAccess | "no_credentials" | null> {
  const db = env.CONSUMER_DB!;
  const now = Math.floor(Date.now() / 1000);
  let presented = false;
  let link: OrderAccess | null = null;

  const oc = cookies.order;
  if (oc) {
    presented = true;
    if (COOKIE_RE.test(oc)) {
      const s = await db
        .prepare(`SELECT order_id FROM order_access_sessions WHERE id_hash = ? AND revoked_at IS NULL AND expires_at > ?`)
        .bind(await sha256Hex(oc), now)
        .first<{ order_id: string }>();
      if (s && s.order_id === orderId) link = { orderId, via: "link", accountId: null };
    }
  }

  const cc = cookies.consumer;
  if (cc) {
    presented = true;
    if (isWellFormedToken(cc)) {
      const row = await findSession(db, await hashSessionToken(cc));
      if (row && row.revoked_at === null && row.expires_at > now) {
        const o = await db.prepare(`SELECT account_id FROM orders WHERE id = ?`).bind(orderId).first<{ account_id: string }>();
        if (o && o.account_id === row.account_id) return { orderId, via: "owner", accountId: row.account_id };
        if (o && !link) {
          const g = await db
            .prepare(`SELECT 1 AS ok FROM order_grants WHERE account_id = ? AND order_id = ? AND revoked_at IS NULL AND expires_at > ?`)
            .bind(row.account_id, orderId, now)
            .first<{ ok: number }>();
          if (g) return { orderId, via: "grant", accountId: row.account_id };
        }
      }
    }
  }
  return link ?? (presented ? null : "no_credentials");
}

// `noCredentials`: "404" keeps GET /v1/orders/:id's single 404 (#59);
// "401" is the receipt route's contract.
export function requireOrderAccess(noCredentials: "401" | "404"): MiddlewareHandler<{ Bindings: Env; Variables: OrderAccessVariables }> {
  return async (c, next) => {
    if (!c.env.CONSUMER_DB) return c.json({ error: "consumer_unconfigured" }, 503);
    const id = c.req.param("id") ?? "";
    if (!ORDER_ID_RE.test(id)) return c.json(NOT_FOUND, 404, NO_STORE);
    const a = await resolveOrderAccess(c.env, { order: getCookie(c, ORDER_ACCESS_COOKIE), consumer: getCookie(c, CONSUMER_COOKIE) }, id);
    if (a === "no_credentials") return noCredentials === "401" ? c.json({ error: "unauthenticated" }, 401, NO_STORE) : c.json(NOT_FOUND, 404, NO_STORE);
    if (!a) return c.json(NOT_FOUND, 404, NO_STORE);
    c.set("orderAccess", a);
    await next();
  };
}
