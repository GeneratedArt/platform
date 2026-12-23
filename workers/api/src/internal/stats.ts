// /v1/internal/stats — admin-only health snapshot.
// /v1/internal/_throw — admin-only forced 500 to verify request_id.
// /v1/internal/client-error — public, IP rate-limited client error sink.

import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env, JwtPayload } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { readStats } from "../lib/metrics";
import { errorFrames, logError, logEvent } from "../lib/log";
import { captureException, namedError } from "../lib/sentry";
import { SESSION_COOKIE } from "../lib/cookies";
import { resolveLiveSession } from "../auth/jwt";
import { scrubUrls } from "../lib/scrub";
import { isMakerPage, pageId, safeErrorName, safeFrames } from "../lib/clientReport";

// Opportunistic session resolution: returns the JWT payload if a
// valid, non-revoked session cookie is present, else null. Used by
// clientErrorHandler to enrich error reports with user_id when
// available without ever rejecting an unauthenticated request.
async function tryResolveSession(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
): Promise<JwtPayload | null> {
  try {
    const token = getCookie(c, SESSION_COOKIE);
    if (!token) return null;
    const live = await resolveLiveSession(c.env, token);
    return live.ok ? live.payload : null;
  } catch {
    return null;
  }
}

export async function statsHandler(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
) {
  const requestId = c.get("requestId");
  try {
    const snap = await readStats(c.env.DB);
    // Active client-error rate-limit buckets = number of distinct
    // IPs that have reported in the *current* minute window. Earlier
    // versions returned the count of every key in the namespace,
    // which conflated keys across minutes (and across other prefixes
    // if any are added later). Prefix-scope keeps it a meaningful
    // gauge of current load against the 30/min/IP limit.
    let rate_limit_buckets_now = 0;
    let rate_limit_buckets_total = 0;
    try {
      const minute = Math.floor(Date.now() / 60_000);
      const nowList = await c.env.RATE_LIMIT.list({
        prefix: `cerr:${minute}:`,
        limit: 1000,
      });
      rate_limit_buckets_now = nowList.keys.length;
      const allList = await c.env.RATE_LIMIT.list({
        prefix: "cerr:",
        limit: 1000,
      });
      rate_limit_buckets_total = allList.keys.length;
    } catch {
      rate_limit_buckets_now = -1;
      rate_limit_buckets_total = -1;
    }
    return c.json({
      stats: { ...snap, rate_limit_buckets_now, rate_limit_buckets_total },
      env: {
        sentry_configured: Boolean(c.env.SENTRY_DSN),
        sentry_public_configured: Boolean(c.env.SENTRY_DSN_PUBLIC),
        slack_configured: Boolean(c.env.SLACK_WEBHOOK_URL),
        uptime_base: c.env.UPTIME_PUBLIC_BASE ?? null,
      },
      request_id: requestId,
    });
  } catch (err) {
    logError(requestId, "stats_handler_failed", err);
    return c.json({ error: "stats_failed", request_id: requestId }, 500);
  }
}

export async function throwHandler(
  _c: Context<{ Bindings: Env; Variables: AuthVariables }>,
): Promise<Response> {
  throw new Error("forced_internal_throw_for_smoke_test");
}

const CLIENT_ERROR_MAX_BYTES = 4 * 1024;
const CLIENT_ERROR_LIMIT_PER_MIN = 30;

export async function clientErrorHandler(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
) {
  const requestId = c.get("requestId");

  // Per-IP rate limit: 30 reports / minute. Prevents an abusive page
  // from filling the log pipeline or burning Sentry quota.
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const minute = Math.floor(Date.now() / 60_000);
  const rlKey = `cerr:${minute}:${ip}`;
  try {
    const cur = await c.env.RATE_LIMIT.get(rlKey);
    const n = cur ? parseInt(cur, 10) : 0;
    if (n >= CLIENT_ERROR_LIMIT_PER_MIN) {
      return c.json({ error: "rate_limited", request_id: requestId }, 429);
    }
    await c.env.RATE_LIMIT.put(rlKey, String(n + 1), { expirationTtl: 90 });
  } catch {
    // KV outage — fail open rather than block error reporting
  }

  const len = parseInt(c.req.header("content-length") ?? "0", 10);
  if (Number.isFinite(len) && len > CLIENT_ERROR_MAX_BYTES) {
    return c.json({ error: "payload_too_large", request_id: requestId }, 413);
  }
  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "bad_json", request_id: requestId }, 400);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  // Two shapes (REL-510a #40). A maker page keeps its scrubbed message and
  // stack. Any other page is a consumer page, whose error text can quote
  // health data: only the error name, frames and a page id are kept, in the
  // log and in the error tracker, whatever the browser sent.
  const maker = isMakerPage(b.page);
  let fields: Record<string, unknown>;
  let err: Error;
  let page: string;
  let userId: number | null = null;
  if (maker) {
    // REL-607a: no query string, fragment or id-like path segment, even if
    // the client skipped its own scrub.
    const message = typeof b.message === "string" ? scrubUrls(b.message.slice(0, 500)) : "(no message)";
    const stack = typeof b.stack === "string" ? scrubUrls(b.stack.slice(0, 4000)) : null;
    page = b.page as string;
    // This route is public so reporting still works for logged-out crashes.
    // When a valid session cookie *is* present, attach user_id so we can
    // correlate browser exceptions to a uid in Sentry.
    userId = (await tryResolveSession(c))?.uid ?? null;
    fields = { page, message, stack, ua: c.req.header("user-agent")?.slice(0, 200) ?? null, user_id: userId };
    err = new Error(message);
    if (stack) err.stack = stack;
  } else {
    page = pageId(b.page);
    const name = safeErrorName(b.name);
    const frames = safeFrames(Array.isArray(b.frames) ? b.frames : errorFrames(typeof b.stack === "string" ? b.stack.slice(0, 4000) : null));
    fields = { name, frames, page };
    err = namedError(name, frames);
  }
  logEvent("client_error", { request_id: requestId, ...fields }, "error");

  // Forward to a *separate* Sentry project via SENTRY_DSN_PUBLIC so
  // browser-side noise has its own quota / sampling and doesn't
  // crowd out worker exceptions on SENTRY_DSN. ctx.waitUntil keeps
  // the runtime alive until the envelope POST completes.
  if (c.env.SENTRY_DSN_PUBLIC) {
    const p = captureException(
      { ...c.env, SENTRY_DSN: c.env.SENTRY_DSN_PUBLIC } as Env,
      err,
      {
        request_id: requestId,
        route: "client",
        tags: { source: "client", page },
        user_id: userId,
      },
    ).catch(() => null);
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      void p;
    }
  }
  return c.json({ ok: true, request_id: requestId });
}

// ── POST /v1/internal/csp-report (REL-607a) ─────────────────────────────
// Public, per-IP limited like client-error. Accepts the legacy
// `application/csp-report` body and the Reporting API
// `application/reports+json` array. Logs only the directive, the origin of
// the blocked resource (or its keyword: inline, eval) and the path of the
// document: never a query string, fragment, the raw report or a user id.
const CSP_REPORT_MAX_BYTES = 4 * 1024;
const CSP_REPORT_LIMIT_PER_MIN = 30;

function blockedOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  if (/^[a-z-]+$/i.test(raw)) return raw.toLowerCase(); // inline, eval, data, blob, self
  try { return new URL(raw).origin; } catch { return null; }
}
function documentPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try { return scrubUrls(new URL(raw).pathname); } catch { return null; }
}

export async function cspReportHandler(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
) {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const rlKey = `csp:${Math.floor(Date.now() / 60_000)}:${ip}`;
  try {
    const cur = await c.env.RATE_LIMIT.get(rlKey);
    const n = cur ? parseInt(cur, 10) : 0;
    if (n >= CSP_REPORT_LIMIT_PER_MIN) return c.json({ error: "rate_limited" }, 429);
    await c.env.RATE_LIMIT.put(rlKey, String(n + 1), { expirationTtl: 90 });
  } catch {
    // KV outage: fail open, the body is small and the log line bounded
  }
  const len = parseInt(c.req.header("content-length") ?? "0", 10);
  if (Number.isFinite(len) && len > CSP_REPORT_MAX_BYTES) return c.json({ error: "payload_too_large" }, 413);
  const text = await c.req.text();
  if (text.length > CSP_REPORT_MAX_BYTES) return c.json({ error: "payload_too_large" }, 413);
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { return c.body(null, 204); }
  const items: Record<string, unknown>[] = [];
  if (Array.isArray(body)) {
    for (const r of body.slice(0, 5)) {
      const rb = (r && typeof r === "object" ? (r as Record<string, unknown>).body : null) as Record<string, unknown> | null;
      if (rb) items.push({ directive: rb.effectiveDirective ?? rb.violatedDirective, blocked: rb.blockedURL, doc: rb.documentURL });
    }
  } else if (body && typeof body === "object") {
    const r = (body as Record<string, unknown>)["csp-report"] as Record<string, unknown> | undefined;
    if (r) items.push({ directive: r["effective-directive"] ?? r["violated-directive"], blocked: r["blocked-uri"], doc: r["document-uri"] });
  }
  for (const it of items) {
    logEvent("csp_violation", {
      request_id: c.get("requestId"),
      violated_directive: typeof it.directive === "string" ? it.directive.slice(0, 64) : null,
      blocked_origin: blockedOrigin(it.blocked),
      document_path: documentPath(it.doc),
    }, "warn");
  }
  return c.body(null, 204);
}
