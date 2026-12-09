import type { Context } from "hono";
import type { Env } from "../types";
import { getAuthUser, type AuthVariables } from "./middleware";
import { getUserById } from "../db/users";
import { getFollowCounts } from "../db/follows";
import { clearSessionCookie } from "../lib/cookies";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE } from "../lib/cookies";
import { revokedBeforeKey, SESSION_TTL_SECONDS, verifySessionRotating } from "./jwt";

export { patchMeHandler } from "../users/handlers";

export async function meHandler(
  c: Context<{ Bindings: Env; Variables: AuthVariables }>,
) {
  const session = getAuthUser(c);
  const user = await getUserById(c.env.DB, session.uid);
  if (!user) {
    return c.json({ error: "user_not_found" }, 404);
  }
  let socials: Array<{ label: string; url: string }> = [];
  if (user.socials) {
    try {
      const parsed = JSON.parse(user.socials);
      if (Array.isArray(parsed)) {
        socials = parsed.filter(
          (s) => s && typeof s.label === "string" && typeof s.url === "string",
        );
      }
    } catch {
      socials = [];
    }
  }
  const counts = await getFollowCounts(c.env.DB, user.id);
  return c.json({
    user: {
      id: user.id,
      address: user.address,
      handle: user.handle,
      display_name: user.display_name,
      bio: user.bio,
      avatar_url: user.avatar_url,
      cover_image: user.cover_image,
      socials,
      // Task #19: surfaced so the /galleries/new client gate can
      // show the form to verified curators rather than the
      // request-access screen. Always a number (0/1) — never null.
      is_curator: user.is_curator ? 1 : 0,
      created_at: user.created_at,
    },
    counts,
    session: {
      jti: session.jti,
      exp: session.exp,
    },
  });
}

export async function logoutHandler(c: Context<{ Bindings: Env }>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const payload = await verifySessionRotating(c.env, token);
    if (payload) {
      const ttl = Math.max(60, payload.exp - Math.floor(Date.now() / 1000));
      await c.env.SESSIONS.put(`revoked:${payload.jti}`, "1", {
        expirationTtl: ttl,
      });
    }
  }
  clearSessionCookie(c, c.env.COOKIE_DOMAIN);
  return c.json({ ok: true });
}

/**
 * POST /v1/auth/logout-all (REL-606 #97)
 *
 * Revokes every maker session of the caller, on every device: tokens for
 * this uid issued at or before now are rejected by resolveLiveSession.
 * The marker lives as long as the longest possible session.
 */
export async function logoutAllHandler(c: Context<{ Bindings: Env; Variables: AuthVariables }>) {
  const user = c.get("user");
  const now = Math.floor(Date.now() / 1000);
  await c.env.SESSIONS.put(revokedBeforeKey(user.uid), String(now), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  clearSessionCookie(c, c.env.COOKIE_DOMAIN);
  return c.body(null, 204);
}
