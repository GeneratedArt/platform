// Cloudflare Turnstile check for public forms (REL-507 #85). The secret is
// TURNSTILE_SECRET_KEY (wrangler secret). TURNSTILE_MOCK=1 accepts only
// the token "synthetic-pass" and is refused in production.
import type { Env } from "../types";

const VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile(env: Env, token: unknown, action: string, ip: string | null): Promise<boolean> {
  if (typeof token !== "string" || token.length < 1 || token.length > 2048) return false;
  if (env.TURNSTILE_MOCK === "1") {
    if (env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production") return false;
    return token === "synthetic-pass";
  }
  if (!env.TURNSTILE_SECRET_KEY) return false;
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET_KEY);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);
  try {
    const r = await fetch(VERIFY, { method: "POST", body: form });
    if (!r.ok) return false;
    const j = (await r.json()) as { success?: boolean; action?: string };
    return j.success === true && j.action === action;
  } catch {
    return false;
  }
}
