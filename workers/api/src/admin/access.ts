// REL-509 (#76): operator identity. Cloudflare Access sits in front of
// /admin/* and /v1/admin/*; it forwards a signed RS256 JWT in the
// `Cf-Access-Jwt-Assertion` header (or the `CF_Authorization` cookie).
// We verify it against the team's published keys, map its email claim to a
// verified email identity, and load that account's active roles from D1 on
// every request. Anything short of an active role answers one identical
// 404, so the surface cannot be probed.
//
// Header name, certs path and claim names are grade C (#76 "External
// decisions"); re-read them in REL-004a (#25) before production.

import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { accountForEmail, activeRoles } from "../db/roles";
import { checkRateLimit } from "../lib/rateLimit";
import { can, type Permission, type Role } from "./permissions";

export interface Operator {
  accountId: string;
  roles: Role[];
}
export type OperatorVariables = AuthVariables & { operator: Operator };

const NOT_FOUND = { error: "not_found" };
const NO_STORE = { "Cache-Control": "no-store" };
const KEYS_TTL_MS = 10 * 60 * 1000;
const SKEW_S = 60;
// Every page of the workbench together, per operator. A proposal, like the
// limits in lib/routeRateLimit.ts: the owner sets the final number.
export const OPERATOR_PER_MINUTE = 120;

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}
let keyCache: { domain: string; at: number; keys: Map<string, CryptoKey> } | null = null;
export function resetAccessKeyCache(): void {
  keyCache = null;
}

function b64urlBytes(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function b64urlJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function teamDomain(env: Env): string | null {
  const d = (env.CF_ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : null;
}

async function keysFor(domain: string, now: number): Promise<Map<string, CryptoKey>> {
  if (keyCache && keyCache.domain === domain && now - keyCache.at < KEYS_TTL_MS) return keyCache.keys;
  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`access_certs_${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys ?? []) {
    if (k.kty !== "RSA" || !k.kid || !k.n || !k.e) continue;
    keys.set(k.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  keyCache = { domain, at: now, keys };
  return keys;
}

// Returns the verified, lower-cased email claim, or null.
export async function verifyAccessToken(env: Env, token: string, nowMs = Date.now()): Promise<string | null> {
  const domain = teamDomain(env);
  const aud = (env.CF_ACCESS_AUD ?? "").trim();
  if (!domain || !aud) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return null;
  let keys: Map<string, CryptoKey>;
  try {
    keys = await keysFor(domain, nowMs);
    if (!keys.has(header.kid)) {
      resetAccessKeyCache(); // key rotation: one refetch
      keys = await keysFor(domain, nowMs);
    }
  } catch {
    return null;
  }
  const key = keys.get(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const now = Math.floor(nowMs / 1000);
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) return null;
  if (claims.iss !== `https://${domain}`) return null;
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S <= now) return null;
  if (typeof claims.nbf === "number" && claims.nbf - SKEW_S > now) return null;
  if (typeof claims.email !== "string" || !/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(claims.email)) return null;
  return claims.email.trim().toLowerCase();
}

export function accessTokenFrom(c: Context): string | null {
  const h = c.req.header("cf-access-jwt-assertion");
  if (h) return h.trim();
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(c.req.header("cookie") ?? "");
  return m ? m[1] : null;
}

// Resolves the operator or null. Never says why.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function resolveOperator(c: Context<{ Bindings: Env; Variables: any }>): Promise<Operator | null> {
  const env = c.env;
  if (env.ADMIN_WORKBENCH_ENABLED !== "1" || !env.CONSUMER_DB) return null;
  const token = accessTokenFrom(c);
  if (!token || token.length > 8192) return null;
  const email = await verifyAccessToken(env, token);
  if (!email) return null;
  const accountId = await accountForEmail(env.CONSUMER_DB, email);
  if (!accountId) return null;
  const roles = await activeRoles(env.CONSUMER_DB, accountId);
  return roles.length ? { accountId, roles } : null;
}

// 404 for no operator; 403 role_forbidden for an operator whose roles do
// not grant `permission` (the handler for a mutating action writes the
// `denied` audit row itself, so it passes no permission here).
export function requireOperator(permission?: Permission): MiddlewareHandler<{ Bindings: Env; Variables: OperatorVariables }> {
  return async (c, next) => {
    const op = await resolveOperator(c);
    if (!op) return c.json(NOT_FOUND, 404, NO_STORE);
    c.set("operator", op); // before any refusal, so the access line names the operator
    const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `admin:${op.accountId}`, limit: OPERATOR_PER_MINUTE, windowSeconds: 60, onStoreError: "allow" });
    if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, { ...NO_STORE, "Retry-After": String(Math.max(1, rl.resetAt - Math.floor(Date.now() / 1000))) });
    if (permission && !can(op.roles, permission)) return c.json({ error: "role_forbidden" }, 403, NO_STORE);
    await next();
  };
}
