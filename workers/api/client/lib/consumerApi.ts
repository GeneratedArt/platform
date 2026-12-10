/**
 * Consumer API helper (REL-306 #52): credentials included, a 30-second
 * abort, an offline check and typed failures. Never logs bodies, ids or
 * kept numbers.
 */
import { resolveApiBase } from "./apiBase";

export type FailureKind = "offline" | "timeout" | "http";
export class ApiError extends Error {
  /** The error body's other fields (e.g. `order_id`, `fields[]`); never logged. */
  constructor(public kind: FailureKind, public status: number, public code: string, public retryAfter: number | null = null, public detail: Record<string, unknown> | null = null) {
    super(code);
    this.name = "ApiError";
  }
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  /** A body sent as is (an uploaded photo); the caller sets content-type. */
  rawBody?: Blob | ArrayBuffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  base?: string;
  fetchImpl?: typeof fetch;
  online?: () => boolean;
}

function isOnline(): boolean { return typeof navigator === "undefined" || navigator.onLine !== false; }

/** fetch → Response for 2xx; throws ApiError otherwise. */
export async function consumerFetch(path: string, o: ApiOptions = {}): Promise<Response> {
  if (!(o.online ?? isOnline)()) throw new ApiError("offline", 0, "offline");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 30_000);
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  let body: string | Blob | ArrayBuffer | undefined;
  if (o.rawBody !== undefined) body = o.rawBody;
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  let res: Response;
  try {
    res = await (o.fetchImpl ?? fetch)((o.base ?? resolveApiBase()) + path, { method: o.method ?? "GET", headers, body, credentials: "include", signal: ctl.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new ApiError("timeout", 0, "timeout");
    throw new ApiError("offline", 0, "offline");
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return res;
  let code = "error";
  let detail: Record<string, unknown> | null = null;
  try {
    const j = await res.json();
    if (j && typeof j === "object" && !Array.isArray(j)) { detail = j; if (typeof j.error === "string") code = j.error; }
  } catch { /* not JSON */ }
  const ra = Number(res.headers.get("retry-after"));
  throw new ApiError("http", res.status, code, Number.isFinite(ra) && ra > 0 ? ra : null, detail);
}

export async function consumerJson<T>(path: string, o: ApiOptions = {}): Promise<T> {
  return (await consumerFetch(path, o)).json() as Promise<T>;
}

export type ViewState = "signin" | "consent" | "notfound" | "sample" | "rate" | "offline" | "failed";
export interface ErrorView { state: ViewState; retry: boolean; message: string }

/** One place that turns a failure into what the page says. */
export function errorView(e: unknown, next = "/pieces/"): ErrorView {
  const err = e instanceof ApiError ? e : new ApiError("http", 0, "error");
  if (err.kind === "offline") return { state: "offline", retry: true, message: "You are offline. Nothing was lost. Retry when you are back online." };
  if (err.kind === "timeout") return { state: "failed", retry: true, message: "The server took too long to answer. Nothing was lost. Try again." };
  if (err.status === 401) return { state: "signin", retry: false, message: `Sign in again to continue: /account/?next=${encodeURIComponent(next)}` };
  if (err.status === 403 && err.code === "consent_required") return { state: "consent", retry: false, message: "Keeping a piece needs your consent to keep its recipe." };
  if (err.status === 404) return { state: "notfound", retry: false, message: "This piece was not found." };
  if ((err.status === 422 || err.status === 409) && /sample/.test(err.code)) return { state: "sample", retry: false, message: "Examples can be viewed and kept, but not printed." };
  if (err.status === 429) {
    const wait = err.retryAfter ? ` Try again in ${Math.ceil(err.retryAfter / 60)} min.` : " Try again later.";
    return { state: "rate", retry: false, message: "Too many requests." + wait };
  }
  return { state: "failed", retry: true, message: "Something went wrong on our side. Nothing was lost. Try again." };
}
