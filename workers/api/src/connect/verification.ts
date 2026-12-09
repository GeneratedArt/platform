// REL-213 (#87): reminders for the provider verification that lets
// CONNECT_GOOGLE_HEALTH_MODE be "open". This module never opens anything: it
// only raises alerts. The CI guard (scripts/check_provider_verification.mjs)
// refuses an open production mode without an approved record; this job
// covers what CI cannot see, a mode set as a secret, and the calendar.
import type { Env } from "../types";
import { alert } from "../lib/alerts";

export const RENEWAL_WARN_DAYS = 60;
const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type RenewalState = "none" | "ok" | "due" | "expired";

/** State of an assessment that is valid through `validUntil` (YYYY-MM-DD, inclusive). */
export function renewalState(validUntil: string | undefined, nowMs: number): { state: RenewalState; daysLeft: number | null } {
  if (!validUntil || !DATE.test(validUntil)) return { state: "none", daysLeft: null };
  const end = Date.parse(`${validUntil}T00:00:00Z`) + DAY_MS;
  const daysLeft = Math.ceil((end - nowMs) / DAY_MS);
  if (daysLeft <= 0) return { state: "expired", daysLeft: 0 };
  return { state: daysLeft <= RENEWAL_WARN_DAYS ? "due" : "ok", daysLeft };
}

/** Daily job. Returns what it raised, for tests. */
export async function checkProviderRenewal(env: Env, nowMs = Date.now()): Promise<string | null> {
  const open = env.CONNECT_GOOGLE_HEALTH_MODE === "open";
  const { state, daysLeft } = renewalState(env.GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL, nowMs);
  const key = "provider_verification:google_health";
  if (state === "none") {
    if (!open) return null;
    await alert(env, { key, severity: "page", summary: "provider_open_unverified", fields: { error_code: "no_valid_until" } });
    return "provider_open_unverified";
  }
  if (state === "expired") {
    await alert(env, { key, severity: open ? "page" : "warn", summary: "provider_assessment_expired", fields: { count: 0, status: open ? "open" : "invite_only" } });
    return "provider_assessment_expired";
  }
  if (state === "due") {
    await alert(env, { key, severity: "warn", summary: "provider_renewal_due", fields: { count: daysLeft, status: open ? "open" : "invite_only" } });
    return "provider_renewal_due";
  }
  return null;
}
