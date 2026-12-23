// Per-job asset and callback tokens (REL-502b #62). Deterministic: a
// retried create sends the same URLs. Never stored in plain text; the
// database keeps SHA-256 hex for lookup. Raising token_version revokes
// (tokenRevoked); the next submit stores the new hashes.

import type { Env } from "../types";

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function deriveToken(key: string, purpose: "asset" | "callback", jobId: string, version: number): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${purpose}:${jobId}:${version}`)));
}

export async function tokenHash(token: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function tokenKey(env: Env): string {
  const k = env.SUPPLIER_TOKEN_KEY;
  if (!k || k.length < 32) throw new Error("supplier_token_key_unconfigured");
  return k;
}

/** True when the job's token_version was raised after this token's hash was stored. */
export async function tokenRevoked(env: Env, purpose: "asset" | "callback", jobId: string, version: number, token: string): Promise<boolean> {
  return version > 1 && token !== (await deriveToken(tokenKey(env), purpose, jobId, version));
}

/** File address of a further print in the same job (#89): its own token, revoked with the job's. */
export async function lineAsset(env: Env, jobId: string, orderLineId: string, version: number): Promise<{ url: string; hash: string }> {
  const t = await deriveToken(tokenKey(env), "asset", `${jobId}:${orderLineId}`, version);
  return { url: `${(env.PUBLIC_API_BASE ?? "").replace(/\/$/, "")}/v1/supplier/assets/${t}`, hash: await tokenHash(t) };
}

export async function jobTokens(env: Env, jobId: string, version: number) {
  const key = tokenKey(env);
  const asset = await deriveToken(key, "asset", jobId, version);
  const callback = await deriveToken(key, "callback", jobId, version);
  const base = (env.PUBLIC_API_BASE ?? "").replace(/\/$/, "");
  if (!base) throw new Error("public_api_base_unconfigured");
  return {
    assetUrl: `${base}/v1/supplier/assets/${asset}`,
    callbackUrl: `${base}/v1/webhooks/supplier/${callback}`,
    assetHash: await tokenHash(asset),
    callbackHash: await tokenHash(callback),
  };
}
