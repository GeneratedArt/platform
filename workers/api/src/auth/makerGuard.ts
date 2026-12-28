// Maker-side request guards (REL-606 #97).
//
// makerOriginGuard  POST, PATCH, PUT and DELETE that carry the maker
//                   session cookie (`ga_session`), plus the SIWE and
//                   logout routes, must send an Origin listed in
//                   ALLOWED_ORIGINS: 403 `bad_origin`. With a body, the
//                   Content-Type must be application/json (an image for
//                   POST /v1/support/uploads): 415 `unsupported_media_type`.
//                   MAKER_ORIGIN_CHECK=report logs and lets the request
//                   through (rollback switch); unset or `enforce` blocks.
//                   Consumer routes have their own check (requireAllowedOrigin,
//                   403 origin_forbidden) and never read `ga_session`, so a
//                   request without the maker cookie is left to them.
// makerBodyLimit    one global request-body cap before any handler: 1 MB,
//                   larger only for the upload routes. 413
//                   `payload_too_large`.

import { routePath } from "hono/route";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "./middleware";
import { SESSION_COOKIE } from "../lib/cookies";
import { logEvent, routeTemplate } from "../lib/log";
import { acceptsBody, isAllowedOrigin, STATE_CHANGING_METHODS } from "../consumer/middleware";
import { MAX_KEEP_BYTES } from "../consumer/recipe";
import { MAX_PHOTO_BYTES } from "../support/photos";

type Ctx = { Bindings: Env; Variables: AuthVariables };

/** Routes checked even without a maker cookie (sign-in CSRF, logout). */
const ALWAYS_CHECKED = /^\/v1\/auth\/(siwe\/|logout)/;
/** Never checked here: provider callbacks and browser beacons. */
const EXEMPT = /^\/v1\/(webhooks\/|internal\/client-error$|csp-report$)/;

function hasBody(headers: Headers): boolean {
  const len = headers.get("content-length");
  if (len !== null) return Number(len) > 0;
  return headers.has("transfer-encoding");
}

export const makerOriginGuard: MiddlewareHandler<Ctx> = async (c, next) => {
  if (!STATE_CHANGING_METHODS.has(c.req.method)) return next();
  const path = c.req.path;
  if (EXEMPT.test(path)) return next();
  if (!ALWAYS_CHECKED.test(path) && !getCookie(c, SESSION_COOKIE)) return next();

  let problem: { status: 403 | 415; error: string } | null = null;
  if (!isAllowedOrigin(c.env, c.req.header("origin"))) {
    problem = { status: 403, error: "bad_origin" };
  } else if (hasBody(c.req.raw.headers)) {
    const ct = (c.req.header("content-type") || "").split(";")[0]!.trim().toLowerCase();
    if (!acceptsBody(path, ct)) problem = { status: 415, error: "unsupported_media_type" };
  }
  if (!problem) return next();
  if ((c.env.MAKER_ORIGIN_CHECK || "enforce") === "report") {
    // Route template only, never the raw path (REL-510 #40 allow-list).
    logEvent("maker_origin_check_report", { error_code: problem.error, method: c.req.method, route: routeTemplate(routePath(c, -1)), request_id: c.get("requestId") }, "warn");
    return next();
  }
  return c.json({ error: problem.error }, problem.status);
};

export const MAKER_BODY_LIMIT = 1024 * 1024;

/** Base64 upload routes: the decoded caps live in their handlers. */
const UPLOAD_LIMITS: Array<[RegExp, number]> = [
  [/^\/v1\/datasets\/[a-z0-9-]+\/items$/, 72 * 1024 * 1024], // 50 MB video as base64
  [/^\/v1\/projects\/[0-9]+\/captures$/, 8 * 1024 * 1024], // 5 MB PNG as base64
  [/^\/v1\/galleries\/cover$/, 8 * 1024 * 1024],
  // REL-305 Keep: a base64 preview up to 2 MB; the handler enforces MAX_KEEP_BYTES itself
  [/^\/v1\/pieces$/, MAX_KEEP_BYTES],
  // #85: the handler answers its own `too_large` above MAX_PHOTO_BYTES
  [/^\/v1\/support\/uploads$/, 2 * MAX_PHOTO_BYTES],
];

const limiters = new Map<number, MiddlewareHandler>();
function limiter(maxSize: number): MiddlewareHandler {
  let l = limiters.get(maxSize);
  if (!l) {
    l = bodyLimit({ maxSize, onError: (c) => c.json({ error: "payload_too_large", max_bytes: maxSize }, 413) });
    limiters.set(maxSize, l);
  }
  return l;
}

export const makerBodyLimit: MiddlewareHandler<Ctx> = async (c, next) => {
  if (!STATE_CHANGING_METHODS.has(c.req.method)) return next();
  const path = c.req.path;
  const max = UPLOAD_LIMITS.find(([re]) => re.test(path))?.[1] ?? MAKER_BODY_LIMIT;
  return limiter(max)(c, next);
};
