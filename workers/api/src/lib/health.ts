// GET /health body (REL-002, GeneratedArt/platform#23).
//
// Reports which environment answered and whether the consumer bindings are
// present. Booleans only: a database id, bucket name or secret never appears.
// Binding presence is read generically so this file does not depend on
// which issue declares a given binding on `Env`.
import type { Env } from "../types";

export type HealthEnv = "dev" | "staging" | "production";

export interface HealthBody {
  ok: true;
  service: "generatedart-api";
  ts: number;
  env: HealthEnv;
  consumer: { db: boolean; bucket: boolean };
}

export function healthEnv(value: string | undefined): HealthEnv {
  return value === "staging" || value === "production" ? value : "dev";
}

function bound(env: Env, name: string): boolean {
  const v = (env as unknown as Record<string, unknown>)[name];
  return v !== undefined && v !== null && typeof v === "object";
}

export function healthBody(env: Env, ts: number): HealthBody {
  return {
    ok: true,
    service: "generatedart-api",
    ts,
    env: healthEnv(env.ENVIRONMENT),
    consumer: { db: bound(env, "CONSUMER_DB"), bucket: bound(env, "CONSUMER_BUCKET") },
  };
}
