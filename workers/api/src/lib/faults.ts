// Fault injection for kill and timeout tests (REL-502b #62, shared with
// REL-608a #69). A no-op unless FAULT_INJECT lists the point and the
// environment is not production. FAULT_INJECT is a comma-separated list.

import type { Env } from "../types";

export class InjectedFault extends Error {
  constructor(readonly point: string) {
    super(`fault:${point}`);
    this.name = "InjectedFault";
  }
}

export function faultActive(env: Pick<Env, "FAULT_INJECT" | "ENVIRONMENT" | "SENTRY_ENVIRONMENT">, name: string): boolean {
  if (!env.FAULT_INJECT) return false;
  if (env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production") return false;
  return env.FAULT_INJECT.split(",").map((s) => s.trim()).includes(name);
}

export function faultPoint(env: Pick<Env, "FAULT_INJECT" | "ENVIRONMENT" | "SENTRY_ENVIRONMENT">, name: string): void {
  if (faultActive(env, name)) throw new InjectedFault(name);
}
