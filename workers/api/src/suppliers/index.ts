// getSupplierClient (REL-502a #55): fails closed. Follows the RENDER_MOCK
// convention: the mock is opt-in and refused in production.

import type { Env } from "../types";
import { MockSupplier } from "./mock";
import { createProdigiClient, MAPPING_VERIFIED } from "./prodigi";
import { SupplierError, type SupplierClient } from "./types";
import type { HttpDeps } from "./http";

export function isProduction(env: Pick<Env, "ENVIRONMENT" | "SENTRY_ENVIRONMENT">): boolean {
  return env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production";
}

// One mock per isolate so a test or `wrangler dev` session can script it.
let sharedMock: MockSupplier | null = null;
export function mockSupplier(): MockSupplier {
  return (sharedMock ??= new MockSupplier());
}
export function resetMockSupplier(m: MockSupplier | null = null): void {
  sharedMock = m;
}

export function getSupplierClient(env: Env, deps: Partial<HttpDeps> = {}): SupplierClient {
  const which = (env.SUPPLIER ?? "").trim();
  if (!which) throw new SupplierError("unconfigured", "supplier_unconfigured");
  if (which === "mock") {
    if (isProduction(env)) throw new SupplierError("unconfigured", "supplier_unconfigured: mock refused in production");
    return mockSupplier();
  }
  if (which === "prodigi") {
    const base = env.SUPPLIER_API_BASE, key = env.SUPPLIER_API_KEY, version = env.SUPPLIER_API_VERSION;
    if (!base || !key || !version) throw new SupplierError("unconfigured", "supplier_unconfigured");
    if (isProduction(env) && !MAPPING_VERIFIED) {
      throw new SupplierError("unconfigured", "supplier_unconfigured: adapter mapping not verified (REL-004a)");
    }
    return createProdigiClient({ base, key, version }, { fetch: deps.fetch ?? fetch, now: deps.now, log: deps.log });
  }
  throw new SupplierError("unconfigured", "supplier_unconfigured");
}
