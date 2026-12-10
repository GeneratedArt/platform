// Fault injection for kill and timeout tests (REL-502b #62, shared with
// REL-608a #69). A no-op in production. A point is active when FAULT_INJECT
// (comma-separated) lists it, or when the #69 test hook armed it: an armed
// point fires for its next `count` hits within 10 minutes. The arm is kept
// per isolate (checked synchronously here) and mirrored to KV `fault:{point}`
// with a 10-minute TTL so a journey can read back what it armed.

import type { Env } from "../types";

export class InjectedFault extends Error {
  constructor(readonly point: string) {
    super(`fault:${point}`);
    this.name = "InjectedFault";
  }
}

// Points the #69 hook accepts; WIRED are the ones the code reads today.
export const WIRED_FAULT_POINTS = ["after_supplier_create_before_persist", "supplier_create_timeout", "supplier_lookup_error", "after_paid_batch_before_workflow_start"];
export const FAULT_POINTS = [...WIRED_FAULT_POINTS, "refund_failed", "master_missing", "mail_fail"];
export const FAULT_TTL_S = 600;

type FaultEnv = Pick<Env, "FAULT_INJECT" | "ENVIRONMENT" | "SENTRY_ENVIRONMENT">;
const armed = new Map<string, { left: number; until: number }>();

const isProd = (env: FaultEnv) => env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production";

export function faultActive(env: FaultEnv, name: string): boolean {
  if (isProd(env)) return false;
  const a = armed.get(name);
  if (a && a.left > 0 && Date.now() < a.until) return true;
  if (!env.FAULT_INJECT) return false;
  return env.FAULT_INJECT.split(",").map((s) => s.trim()).includes(name);
}

export function faultPoint(env: FaultEnv, name: string): void {
  if (!faultActive(env, name)) return;
  const a = armed.get(name);
  if (a && a.left > 0) {
    a.left -= 1;
    if (a.left === 0) armed.delete(name);
  }
  throw new InjectedFault(name);
}

/** Arms `point` for `count` hits (#69 test hook only; refused in production). */
export async function armFault(env: FaultEnv & Pick<Env, "RATE_LIMIT">, point: string, count: number): Promise<void> {
  if (isProd(env)) throw new Error("fault_injection_refused_in_production");
  armed.set(point, { left: count, until: Date.now() + FAULT_TTL_S * 1000 });
  try {
    await env.RATE_LIMIT.put(`fault:${point}`, String(count), { expirationTtl: FAULT_TTL_S });
  } catch {
    // KV is a read-back aid only; the in-isolate arm is what fires.
  }
}

export function disarmAllFaults(): void {
  armed.clear();
}
