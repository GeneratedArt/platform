// Admin gate for /v1/internal/* (REL-606 #97). Three conditions, all needed:
//   1. a live maker session (requireAuth runs first)
//   2. the session's user id is listed in ADMIN_USER_IDS. Ids never change;
//      handles do, and a vacated handle can be claimed by someone else.
//   3. a valid Cloudflare Access assertion, checked as the workbench checks it
// Closed by default: with no ids, or no Access application configured, every
// route answers 403 admin_unconfigured.

import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { getAuthUser, type AuthVariables } from "./middleware";
import { accessTokenFrom, verifyAccessToken } from "../admin/access";

export const requireAdmin: MiddlewareHandler<{
  Bindings: Env;
  Variables: AuthVariables;
}> = async (c, next) => {
  const session = getAuthUser(c);
  const allow = parseAdminIds(c.env.ADMIN_USER_IDS);
  if (allow.length === 0 || !c.env.CF_ACCESS_TEAM_DOMAIN || !c.env.CF_ACCESS_AUD) {
    return c.json({ error: "admin_unconfigured" }, 403);
  }
  if (!allow.includes(session.uid)) return c.json({ error: "not_admin" }, 403);
  const token = accessTokenFrom(c);
  if (!token || token.length > 8192 || !(await verifyAccessToken(c.env, token))) {
    return c.json({ error: "access_required" }, 403);
  }
  await next();
};

/** Comma-separated positive integers; anything else in the list is ignored. */
export function parseAdminIds(raw: string | undefined): number[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[1-9][0-9]{0,15}$/.test(s))
    .map(Number)
    .filter(Number.isSafeInteger);
}
