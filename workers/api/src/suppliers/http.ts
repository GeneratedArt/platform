// Supplier HTTP policy (REL-502a #55): 8 s timeout, one retry on a network
// error, timeout or 5xx, none on 4xx; typed errors. Logs name, version,
// operation, status, duration and error code only — never the key, a
// postal code or a body.

import { SupplierError } from "./types";
import { logEvent } from "../lib/log";

export interface HttpDeps {
  fetch: typeof fetch;
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
}

export interface CallMeta {
  supplier: string;
  apiVersion: string;
  op: string;
}

export const SUPPLIER_TIMEOUT_MS = 8000;

function errorFor(status: number): SupplierError {
  if (status === 401 || status === 403) return new SupplierError("auth", "supplier auth failed", status);
  if (status === 404) return new SupplierError("not_found", "supplier resource not found", status);
  if (status === 429) return new SupplierError("rate_limited", "supplier rate limited", status);
  if (status >= 500) return new SupplierError("unavailable", "supplier unavailable", status);
  return new SupplierError("bad_response", `supplier answered ${status}`, status);
}

async function once(deps: HttpDeps, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await deps.fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function supplierFetch(
  deps: HttpDeps,
  meta: CallMeta,
  url: string,
  init: RequestInit,
  { timeoutMs = SUPPLIER_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<unknown> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((l) => { const { msg, ...rest } = l as Record<string, unknown>; logEvent(String(msg), rest); });
  const started = now();
  let lastErr: SupplierError | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let res: Response;
    try {
      res = await once(deps, url, init, timeoutMs);
    } catch (e) {
      const aborted = (e as Error)?.name === "AbortError";
      lastErr = new SupplierError(aborted ? "timeout" : "unavailable", aborted ? "supplier timed out" : "supplier network error");
      log({ msg: "supplier_call", ...meta, attempt, status: null, ms: now() - started, code: lastErr.code });
      continue;
    }
    if (res.ok) {
      log({ msg: "supplier_call", ...meta, attempt, status: res.status, ms: now() - started, code: null });
      try {
        return await res.json();
      } catch {
        throw new SupplierError("bad_response", "supplier body is not JSON", res.status);
      }
    }
    lastErr = errorFor(res.status);
    log({ msg: "supplier_call", ...meta, attempt, status: res.status, ms: now() - started, code: lastErr.code });
    if (res.status < 500) throw lastErr;
  }
  throw lastErr ?? new SupplierError("unavailable");
}
