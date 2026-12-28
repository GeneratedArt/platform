// Per-request access middleware. Runs first in the chain so:
//   1. every response — including 4xx, errors, and 404s — carries an
//      x-request-id header,
//   2. every JSON error body is rewritten to include `request_id`
//      (centralized so individual handlers don't have to remember),
//   3. exceptions thrown from downstream are captured and surfaced
//      in the structured access log line alongside status/latency.
//
// The middleware itself never throws — all logging is best-effort.

import { routePath } from "hono/route";
import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { newRequestId, logAccess, setLogStrict, errorCode, errorFrames, routeTemplate } from "../lib/log";
import { safeBumpRequest } from "../lib/metrics";
import { ipPrefix } from "../lib/ipPrefix";
import { isConsumerRoute } from "../consumer/routes";

// Routes whose body is fixed by contract and must not gain `request_id`
// (the id is still sent in the response header). REL-604b #81.
export const EXACT_BODY_ROUTES = new Set(["/health/ops"]);

const REQUEST_ID_HEADER = "x-request-id";
const INBOUND_RE = /^[A-Za-z0-9._-]{8,64}$/;

export const accessMiddleware: MiddlewareHandler<{
  Bindings: Env;
  Variables: AuthVariables;
}> = async (c, next) => {
  setLogStrict(c.env.LOG_STRICT === "1");
  const inbound = c.req.header(REQUEST_ID_HEADER);
  const requestId = inbound && INBOUND_RE.test(inbound) ? inbound : newRequestId();
  c.set("requestId", requestId);
  c.header(REQUEST_ID_HEADER, requestId);

  const t0 = Date.now();
  let caught: unknown = null;
  try {
    await next();
  } catch (err) {
    // Capture for the access log; rethrow so app.onError still
    // produces the 500 response (which is what the user sees).
    caught = err;
    throw err;
  } finally {
    const latency_ms = Date.now() - t0;
    // The matched route template; never the raw path, which can carry
    // anything a client typed (REL-510 #40).
    // Hono 5 restores the middleware index after next(); select the terminal
    // registered route instead to retain the endpoint template.
    const matchedPath = routePath(c, -1);
    const route = routeTemplate(matchedPath);
    // app.onError handles handler errors inside next(), so they reach here
    // as c.error rather than as a throw.
    const failure: unknown = caught ?? c.error ?? null;
    // c.res may not exist if we're rethrowing; guard accordingly.
    const status = c.res ? c.res.status : 500;

    // Rewrite JSON error bodies to include request_id when missing.
    // Cheap to skip for non-JSON or 2xx responses.
    if (
      c.res &&
      status >= 400 &&
      !EXACT_BODY_ROUTES.has(matchedPath) &&
      (c.res.headers.get("content-type") ?? "").includes("application/json")
    ) {
      try {
        const cloned = c.res.clone();
        const body = await cloned.json<Record<string, unknown>>();
        if (body && typeof body === "object" && !("request_id" in body)) {
          const rebuilt = new Response(
            JSON.stringify({ ...body, request_id: requestId }),
            {
              status: c.res.status,
              statusText: c.res.statusText,
              headers: c.res.headers,
            },
          );
          c.res = rebuilt;
          c.header(REQUEST_ID_HEADER, requestId);
        }
      } catch {
        // body wasn't JSON object — leave it alone
      }
    }

    try {
      const consumer = isConsumerRoute(c.req.path);
      const operator = (c as unknown as { get(k: "operator"): { accountId: string } | undefined }).get("operator");
      logAccess({
        request_id: requestId,
        route,
        method: c.req.method,
        status,
        latency_ms,
        // Consumer routes log no user id and only the /24 or /48 (REL-510a
        // #40); maker routes keep the existing behaviour.
        user_id: consumer ? null : (c.get("user")?.uid ?? null),
        ...(operator ? { operator_id: operator.accountId } : {}),
        ip: consumer
          ? ipPrefix(c.req.header("cf-connecting-ip"))
          : (c.req.header("cf-connecting-ip") ?? null),
        error_code: failure ? errorCode(failure) : null,
        error_frames: failure instanceof Error ? errorFrames(failure.stack) : null,
      });
    } catch {
      // never let logging crash a response
    }

    if (!route.startsWith("/v1/internal/")) {
      // Tie the metric write to the request lifecycle so CF doesn't
      // cancel the D1 write once the response is flushed. Without
      // waitUntil, bursty traffic silently drops counter rows and
      // /v1/internal/stats under-reports.
      const p = safeBumpRequest(c.env, { route, status, latency_ms });
      try {
        c.executionCtx.waitUntil(p);
      } catch {
        void p;
      }
    }
  }
};
