// Status links (REL-405 #65). The token is 32 random bytes, never derived
// from the order; only its SHA-256 is stored. It travels in the URL
// fragment (`/orders/view/#t=...`), so it never reaches a server log or a
// Referer header, and is exchanged by POST for a one-hour, one-order
// cookie. No route accepts a token in a URL.

import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import { checkRateLimit } from "../lib/rateLimit";
import { ORDER_ACCESS_COOKIE, ORDER_ACCESS_TTL_S, orderAccessCookieHeader } from "../lib/cookies";
import { newId } from "../db/orders";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const NO_STORE = { "Cache-Control": "no-store" };
const LINK_INVALID = { error: "link_invalid" };

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function linkTtlSeconds(env: Env): number {
  const n = Number(env.ORDER_LINK_TTL_DAYS);
  return (Number.isFinite(n) && n > 0 && n <= 400 ? n : 120) * 86400;
}
export function siteOrigin(env: Env): string {
  return (env.SITE_ORIGIN ?? "https://generatedart.com").replace(/\/+$/, "");
}

// The plain token exists only in the returned string.
export async function mintStatusLink(env: Env, orderId: string, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const token = randomToken();
  await env.CONSUMER_DB!
    .prepare(`INSERT INTO order_links (id, order_id, token_hash, purpose, created_at, expires_at) VALUES (?, ?, ?, 'status', ?, ?)`)
    .bind(newId("olk"), orderId, await sha256Hex(token), now, now + linkTtlSeconds(env))
    .run();
  return `${siteOrigin(env)}/orders/view/#t=${token}`;
}
export const statusUrlFor = mintStatusLink;

function clientIp(c: Context): string {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (ip.includes(":")) return ip.split(":").slice(0, 4).join(":"); // IPv6 /64
  return ip.split(".").slice(0, 3).join("."); // IPv4 /24
}

// POST /v1/orders/link/exchange {token}
export async function exchangeLinkHandler(c: Context<{ Bindings: Env }>) {
  const env = c.env;
  const db = env.CONSUMER_DB;
  if (!db) return c.json({ error: "consumer_unconfigured" }, 503, NO_STORE);
  const ipRl = await checkRateLimit(env.RATE_LIMIT, { key: `olx_ip:${clientIp(c)}`, limit: 10, windowSeconds: 60 });
  if (!ipRl.ok) return c.json({ error: "rate_limited" }, 429, NO_STORE);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_request" }, 400, NO_STORE);
  }
  const token = (body as { token?: unknown })?.token;
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return c.json({ error: "invalid_request" }, 400, NO_STORE);
  const hash = await sha256Hex(token);
  const tokRl = await checkRateLimit(env.RATE_LIMIT, { key: `olx_tok:${hash.slice(0, 32)}`, limit: 5, windowSeconds: 60 });
  if (!tokRl.ok) return c.json({ error: "rate_limited" }, 429, NO_STORE);

  const now = Math.floor(Date.now() / 1000);
  const link = await db
    .prepare(`SELECT id, order_id FROM order_links WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`)
    .bind(hash, now)
    .first<{ id: string; order_id: string }>();
  if (!link) return c.json(LINK_INVALID, 404, NO_STORE);

  const cookie = randomToken();
  const expiresAt = now + ORDER_ACCESS_TTL_S;
  await db.batch([
    db.prepare(`INSERT INTO order_access_sessions (id_hash, order_id, link_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)`).bind(await sha256Hex(cookie), link.order_id, link.id, now, expiresAt),
    db.prepare(`UPDATE order_links SET last_exchanged_at = ?, exchange_count = exchange_count + 1 WHERE id = ?`).bind(now, link.id),
  ]);
  c.header("Set-Cookie", orderAccessCookieHeader(cookie, ORDER_ACCESS_TTL_S), { append: true });
  return c.json({ order: { id: link.order_id }, access: { expires_at: expiresAt } }, 200, NO_STORE);
}

// DELETE /v1/orders/link/session
export async function endLinkSessionHandler(c: Context<{ Bindings: Env }>) {
  const v = getCookie(c, ORDER_ACCESS_COOKIE);
  if (v && TOKEN_RE.test(v) && c.env.CONSUMER_DB) {
    await c.env.CONSUMER_DB.prepare(`UPDATE order_access_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id_hash = ?`).bind(Math.floor(Date.now() / 1000), await sha256Hex(v)).run();
  }
  c.header("Set-Cookie", orderAccessCookieHeader("", 0), { append: true });
  return c.body(null, 204, NO_STORE);
}

// Grant issuer for order lookup (REL-105 #78, PR #142): same read scope as
// the status-link cookie, attached to the visitor's consumer account.
export async function attachOrderGrant(env: Env, g: { accountId: string; orderId: string; source: "lookup" | "status_link"; now: number }): Promise<void> {
  await env.CONSUMER_DB!
    .prepare(
      `INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, order_id) DO UPDATE SET source = excluded.source, expires_at = excluded.expires_at, revoked_at = NULL`,
    )
    .bind(g.accountId, g.orderId, g.source, g.now, g.now + linkTtlSeconds(env))
    .run();
}
