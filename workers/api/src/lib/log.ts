// Structured logging, behind a field allow-list (REL-510 #40).
//
// Every line goes through emit(): its keys are checked against LOG_FIELDS for
// its message type, unknown keys are dropped and counted (dropped_fields on
// the line, droppedFieldCount() for tests), and under strict mode (LOG_STRICT=1,
// tests only) an unknown key or an unlisted message type throws. Widening a
// list is a reviewed one-line change here; production never throws.
//
//   logAccess(fields)          one line per request (middleware/access.ts)
//   logError(rid, msg, err, x) ad-hoc server errors: code and frames, no text
//   logEvent(msg, fields)      any other message type listed in LOG_FIELDS

import { errorFrames } from "./clientReport";

export { errorFrames };

export type LogLevel = "info" | "warn" | "error";

const BASE = ["ts", "level", "msg", "request_id", "dropped_fields"] as const;

// Per message type. "error" covers every logError() line whatever its msg.
export const LOG_FIELDS: Record<string, readonly string[]> = {
  access: [...BASE, "route", "method", "status", "latency_ms", "surface", "ip", "user_id", "operator_id", "error_code", "error_frames"],
  error: [...BASE, "route", "error_code", "error_message", "error_frames", "job_id", "project_id"],
  // Consumer pages: name, frames, page. The rest is maker pages only (#40).
  client_error: [...BASE, "name", "frames", "page", "message", "stack", "ua", "user_id"],
  csp_violation: [...BASE, "violated_directive", "blocked_origin", "document_path"],
  uptime: [...BASE, "checked", "failed", "results"],
  uptime_skip: [...BASE, "reason"],
  uptime_muted: [...BASE, "url"],
  analytics_event: [...BASE, "event", "props"],
  analytics_rejected: [...BASE, "reason"],
  alert: [...BASE, "alert", "severity", "result", "sink"],
  alert_unrouted: [...BASE, "alert", "severity", "reason", "error_code"],
  // What an alert may carry to the webhook (not a log line of its own).
  alert_fields: [...BASE, "job", "url", "expect", "got", "ms", "route", "status", "count", "error_code", "check", "order_id", "job_id", "refund_id", "rule", "code", "queue", "oldest_age_s", "due_in_h", "firing_for_s"],
  alert_eval: [...BASE, "ok", "reason", "rule", "error_code", "ms", "fired", "reminded", "resolved", "firing", "unavailable", "disabled"],
  cron: [...BASE, "cron", "job", "ok", "ms", "error_code"],
  backup: [...BASE, "ok", "reason", "bytes", "tables", "ms", "error_code"],
  // Commerce (#55-#68), via src/lib/commerceLog.ts: ids, states, codes.
  commerce: [...BASE, "event", "order_id", "refund_id", "dispute_id", "job_id", "quote_id", "attempt_id", "event_id", "type",
    "code", "state", "outcome", "reason", "step", "source", "stage", "due_by", "failure_class", "count", "country",
    "supplier", "api_version", "checked", "missing", "unavailable", "errors", "stale", "attempt", "status", "ms", "op",
    "kind", "lease_s", "basis", "until", "attempt_no", "session_ref",
    "variant_id", "total_minor", "currency", "supplier_quote_status"],
  supplier_call: [...BASE, "supplier", "apiVersion", "op", "attempt", "status", "ms", "code"],
  maker_origin_check_report: [...BASE, "error_code", "method", "route"], // REL-606 #97
  // Consumer mail (REL-110 #33): never the address, subject or body.
  mail: [...BASE, "template", "id", "transport", "status", "last_error_code", "error_code"],
  // One-shot wearable connection (REL-203 #70): never a code, state, verifier, token or provider text.
  connect: [...BASE, "attempt_id", "provider", "status", "error_code", "scopes", "upstream_status"],
  // Disconnect (REL-207 #73): never the request body or its access_token.
  connect_disconnect: [...BASE, "attempt_id", "provider", "reason", "provider_revoked", "deleted", "failed", "replay"],
  // Consumer jobs and lifecycle (REL-309 #77, REL-310 #94): codes and counts only.
  rate_limit_store: [...BASE, "name", "error_code"], // the limiter could not use KV
  export_failed: [...BASE, "error_code"],
  deletion_incomplete: [...BASE, "alert", "participants"],
  retention: [...BASE, "dry_run", "counts", "errors"],
  retention_rule_failed: [...BASE, "alert", "rule"],
  reprint_window_unset: [...BASE, "alert"],
  // REL-108 (#91): outcome code only; never an address.
  wallet_link: [...BASE, "outcome"],
  // REL-309 (#77): a paid order before production is cancelled through
  // REL-406 requestCancel; outcome and refusal codes only.
  deletion_order_cancel: [...BASE, "order_id", "outcome"],
  deletion_deferred_failed: [...BASE, "alert", "order_id", "reason"],
  deletion_order_cancel_pending: [...BASE, "alert", "order_id", "reason"],
};

// The unmatched-route marker; access lines never carry the raw request path.
export const UNMATCHED_ROUTE = "(unmatched)";

/** The matched route template, or UNMATCHED_ROUTE; never c.req.path. */
export function routeTemplate(routePath: string | undefined | null): string {
  return routePath && routePath !== "/*" ? routePath : UNMATCHED_ROUTE;
}

let strict = false;
let dropped = 0;

/** Strict mode: unknown fields and message types throw. Tests only. */
export function setLogStrict(on: boolean): void {
  strict = on;
}
export function droppedFieldCount(): number {
  return dropped;
}
export function resetDroppedFieldCount(): void {
  dropped = 0;
}

type Line = Record<string, unknown>;

/** Keep only allow-listed keys for `type`; count (or, strict, throw on) the rest. */
export function allowFields(type: string, line: Line): Line {
  const allowed = LOG_FIELDS[type];
  if (!allowed) {
    if (strict) throw new Error(`log: message type "${type}" has no LOG_FIELDS entry`);
  }
  const out: Line = {};
  let n = 0;
  for (const [k, v] of Object.entries(line)) {
    if (v === undefined) continue;
    if (allowed && allowed.includes(k)) out[k] = v;
    else if (BASE.includes(k as (typeof BASE)[number]) && k !== "dropped_fields") out[k] = v;
    else {
      if (strict) throw new Error(`log: field "${k}" is not allowed on "${type}" lines`);
      n++;
    }
  }
  if (n) {
    dropped += n;
    out.dropped_fields = n;
  }
  return out;
}

function emit(type: string, level: LogLevel, line: Line): void {
  const safe = allowFields(type, { ts: new Date().toISOString(), level, ...line });
  const text = JSON.stringify(safe);
  if (level === "error") console.error(text);
  else if (level === "warn") console.warn(text);
  else console.log(text);
}

export interface AccessLogFields {
  request_id: string;
  route: string;
  method: string;
  status: number;
  latency_ms: number;
  surface?: "maker" | "consumer";
  user_id?: number | null;
  /** /v1/admin/*: the account id of the operator, once Access and a role are proven (#76). */
  operator_id?: string;
  ip?: string | null;
  // Set when the request threw: the error's name or code and its stack
  // frames (file:line:column), never the message text.
  error_code?: string | null;
  error_frames?: string[] | null;
}

export function newRequestId(): string {
  // crypto.randomUUID is available in the Cloudflare runtime; fall
  // back to a slow path for the unlikely case it isn't.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  let s = "";
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

export function logAccess(fields: AccessLogFields): void {
  const level: LogLevel = fields.status >= 500 ? "error" : fields.status >= 400 ? "warn" : "info";
  emit("access", level, { msg: "access", ...fields });
}

export function logEvent(msg: string, fields: Record<string, unknown> = {}, level: LogLevel = "info"): void {
  emit(msg, level, { ...fields, msg });
}

export function errorCode(err: unknown): string | null {
  if (!err) return null;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) return code;
  if (err instanceof Error) return err.name || "Error";
  return typeof err;
}

// Server-side error text is kept for maker debugging, but short and with
// digits runs and quoted values removed, which is where row data and user
// input end up in driver and fetch errors.
export function errorMessage(err: unknown): string | null {
  const raw = err instanceof Error ? err.message : err == null ? null : String(err);
  if (raw == null) return null;
  return raw
    .replace(/(["'`]).*?\1/g, "$1…$1")
    .replace(/\d[\d.:-]{3,}/g, "#")
    .slice(0, 200);
}

/** `text: false` leaves the message out altogether: consumer routes (#40). */
export function logError(request_id: string, msg: string, err: unknown, extra?: Record<string, unknown>, opts: { text?: boolean } = {}): void {
  emit("error", "error", {
    ...(extra ?? {}),
    msg,
    request_id,
    error_code: errorCode(err),
    error_message: opts.text === false ? undefined : errorMessage(err),
    error_frames: err instanceof Error ? errorFrames(err.stack) : [],
  });
}
