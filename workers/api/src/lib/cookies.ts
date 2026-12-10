import type { Context } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";

export const SESSION_COOKIE = "ga_session";

export function setSessionCookie(
  c: Context,
  token: string,
  domain: string,
  maxAgeSeconds: number,
): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    domain,
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookie(c: Context, domain: string): void {
  deleteCookie(c, SESSION_COOKIE, { domain, path: "/" });
}

// --- Consumer session cookie (REL-101 #32) ---------------------------------
// `__Host-` prefix: browsers only accept it with Secure, Path=/ and no
// Domain, so it is host-only on api.generatedart.com and no other
// *.generatedart.com host can read or overwrite it. Deliberately separate
// from the maker `ga_session` cookie above, which carries
// Domain=.generatedart.com and a wallet JWT.
export const CONSUMER_COOKIE = "__Host-ga_c";

export function consumerCookieHeader(token: string, maxAgeSeconds: number): string {
  return `${CONSUMER_COOKIE}=${token}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function setConsumerCookie(c: Context, token: string, maxAgeSeconds: number): void {
  c.header("Set-Cookie", consumerCookieHeader(token, maxAgeSeconds), { append: true });
}

export function clearConsumerCookie(c: Context): void {
  c.header("Set-Cookie", consumerCookieHeader("", 0), { append: true });
}

// REL-104 (#88): 5-minute passkey login challenge binding. Host-only,
// HttpOnly; the value is random and only its hash is stored.
export const PASSKEY_CHALLENGE_COOKIE = "__Host-ga_pk";
export const PASSKEY_CHALLENGE_TTL_S = 300;

export function setPasskeyChallengeCookie(c: Context, value: string): void {
  c.header("Set-Cookie", `${PASSKEY_CHALLENGE_COOKIE}=${value}; Max-Age=${PASSKEY_CHALLENGE_TTL_S}; Path=/; HttpOnly; Secure; SameSite=Strict`, { append: true });
}

export function clearPasskeyChallengeCookie(c: Context): void {
  c.header("Set-Cookie", `${PASSKEY_CHALLENGE_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`, { append: true });
}

// --- Order-access cookie (REL-405 #65) --------------------------------------
// Issued by POST /v1/orders/link/exchange. Host-only, one hour, bound to one
// order: it reads that order and its receipt and nothing else.
export const ORDER_ACCESS_COOKIE = "__Host-ga_o";
export const ORDER_ACCESS_TTL_S = 3600;

export function orderAccessCookieHeader(value: string, maxAgeSeconds: number): string {
  return `${ORDER_ACCESS_COOKIE}=${value}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}
