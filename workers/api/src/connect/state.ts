// REL-203 (#70): state, PKCE and the sealed flow cookie.
//
// The flow cookie __Host-ga_cx is AES-GCM sealed JSON under a key derived from
// CONNECT_STATE_KEY. Before the callback it holds {attempt_id, state, code_verifier}
// (at most 600 s); after it, {attempt_id, code, code_verifier} (at most 120 s). The
// expiry is inside the sealed payload too, so a replayed cookie value is refused even
// if a client ignores Max-Age. Nothing here is logged.

export const FLOW_COOKIE = "__Host-ga_cx";
export const START_TTL_S = 600;
export const RETURNED_TTL_S = 120;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function randomB64url(byteLength: number): string {
  return b64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** PKCE S256 (RFC 7636): 32 random bytes → 43-character verifier. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomB64url(32);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
}

/** Constant-time string compare (length is not secret here: both sides are fixed-length encodings). */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** A key is usable when it has at least 32 characters (32 random bytes in any encoding). */
export function stateKeyUsable(key: string | undefined): key is string {
  return typeof key === "string" && key.length >= 32;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("ga-connect-cookie:" + secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type FlowCookie =
  | { v: 1; phase: "started"; attempt_id: string; state: string; code_verifier: string; exp: number }
  | { v: 1; phase: "returned"; attempt_id: string; code: string; code_verifier: string; exp: number };

export async function seal(secret: string, payload: FlowCookie): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), enc.encode(JSON.stringify(payload))));
  return `${b64url(iv)}.${b64url(ct)}`;
}

/** Returns null for anything that is not a well-formed, authentic, unexpired cookie. */
export async function unseal(secret: string, value: string | undefined | null, now: number): Promise<FlowCookie | null> {
  if (!value || value.length > 4096) return null;
  const [ivs, cts, extra] = value.split(".");
  if (extra !== undefined || !ivs || !cts) return null;
  const iv = fromB64url(ivs), ct = fromB64url(cts);
  if (!iv || !ct || iv.length !== 12) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(secret), ct);
    const p = JSON.parse(dec.decode(pt)) as FlowCookie;
    if (p?.v !== 1 || typeof p.exp !== "number" || p.exp <= now || typeof p.attempt_id !== "string") return null;
    if (p.phase === "started" && typeof p.state === "string" && typeof p.code_verifier === "string") return p;
    if (p.phase === "returned" && typeof p.code === "string" && typeof p.code_verifier === "string") return p;
    return null;
  } catch {
    return null;
  }
}

export function flowCookieHeader(value: string, maxAge: number): string {
  return `${FLOW_COOKIE}=${value}; Max-Age=${Math.max(0, Math.floor(maxAge))}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearFlowCookieHeader(): string {
  return `${FLOW_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
}
