// Cloudflare Turnstile server-side verification (REL-102 #42, shared with
// REL-103 #43).
//
// verifyTurnstile(env, token, {action, hostnames}) → {ok, code}
//   - TURNSTILE_MOCK="1" (dev and CI only; refused in production by
//     scripts/check_prod_config.mjs): the token "mock-pass" or
//     "mock-pass:<action>" passes, anything else fails. No network call.
//     If the mock is ever on in production anyway, every token fails
//     closed with turnstile_unconfigured (REL-507 #85).
//   - Otherwise POSTs to siteverify with TURNSTILE_SECRET_KEY and checks
//     success, action and hostname. Tokens are single use and last 300 s
//     (Cloudflare docs; grade A per the plan, re-read in REL-004a #25).
//   - Never logs the token.
import type { Env } from "../types";

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult =
  | { ok: true }
  | { ok: false; code: "turnstile_failed" | "turnstile_unconfigured" };

const isProduction = (env: Env) => env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production";

export function turnstileConfigured(env: Env): boolean {
  if (env.TURNSTILE_MOCK === "1") return !isProduction(env);
  return !!env.TURNSTILE_SECRET_KEY;
}

// Hostnames allowed for the widget: the hosts of ALLOWED_ORIGINS.
export function siteHostnames(env: Env): string[] {
  const out: string[] = [];
  for (const o of (env.ALLOWED_ORIGINS || "").split(",")) {
    try {
      out.push(new URL(o.trim()).hostname);
    } catch {
      /* ignore malformed entries */
    }
  }
  return out;
}

export async function verifyTurnstile(
  env: Env,
  token: unknown,
  opts: { action: string; remoteIp?: string | null },
): Promise<TurnstileResult> {
  if (env.TURNSTILE_MOCK === "1") {
    if (isProduction(env)) return { ok: false, code: "turnstile_unconfigured" };
    return token === "mock-pass" || token === `mock-pass:${opts.action}`
      ? { ok: true }
      : { ok: false, code: "turnstile_failed" };
  }
  if (!env.TURNSTILE_SECRET_KEY) return { ok: false, code: "turnstile_unconfigured" };
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return { ok: false, code: "turnstile_failed" };
  }
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET_KEY);
  form.set("response", token);
  if (opts.remoteIp) form.set("remoteip", opts.remoteIp);
  form.set("idempotency_key", crypto.randomUUID());
  try {
    const res = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
    const data = (await res.json()) as { success?: boolean; action?: string; hostname?: string };
    if (!data.success) return { ok: false, code: "turnstile_failed" };
    if (data.action !== opts.action) return { ok: false, code: "turnstile_failed" };
    if (!data.hostname || !siteHostnames(env).includes(data.hostname)) return { ok: false, code: "turnstile_failed" };
    return { ok: true };
  } catch {
    return { ok: false, code: "turnstile_failed" };
  }
}
