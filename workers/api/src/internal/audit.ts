// Maker-side admin writes and their audit log (REL-606 #97).
//   POST /v1/internal/users/:id/curator           {is_curator, reason}
//   POST /v1/internal/models/:slug/visibility     {visibility, reason}
//   GET  /v1/internal/audit?cursor=&limit=
// Each write and its audit row go in one D1 batch, so neither exists alone.

import type { Context } from "hono";
import type { Env } from "../types";
import { getAuthUser, type AuthVariables } from "../auth/middleware";
import { isModelVisibility } from "../db/render";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const NO_STORE = { "Cache-Control": "no-store" };

/** Why an admin does this, in 10 to 500 characters; null when it is missing. */
function reasonOf(body: { reason?: unknown }): string | null {
  const s = typeof body.reason === "string" ? body.reason.trim() : "";
  return s.length < 10 || s.length > 500 ? null : s;
}
const reasonRequired = (c: Ctx) => c.json({ error: "reason_required", min: 10, max: 500 }, 400, NO_STORE);

export async function setCuratorHandler(c: Ctx) {
  const actor = getAuthUser(c).uid;
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: "invalid_id" }, 400, NO_STORE);
  let body: { is_curator?: unknown; reason?: unknown } | null;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400, NO_STORE);
  }
  if (typeof body?.is_curator !== "boolean") return c.json({ error: "invalid_is_curator" }, 400, NO_STORE);
  const reason = reasonOf(body);
  if (!reason) return reasonRequired(c);

  const db = c.env.DB;
  const value = body.is_curator ? 1 : 0;
  const now = Math.floor(Date.now() / 1000);
  // The audit row is written first, from the row as it stands before the update.
  const [audit] = await db.batch([
    db
      .prepare(
        `INSERT INTO admin_audit (actor_user_id, action, target_kind, target_id, reason, before_json, after_json, created_at)
         SELECT ?, 'curator_set', 'user', CAST(id AS TEXT), ?, json_object('is_curator', is_curator), json_object('is_curator', ?), ?
         FROM users WHERE id = ?`,
      )
      .bind(actor, reason, value, now, id),
    db.prepare("UPDATE users SET is_curator = ?, updated_at = ? WHERE id = ?").bind(value, now, id),
  ]);
  if ((audit.meta.changes ?? 0) === 0) return c.json({ error: "user_not_found" }, 404, NO_STORE);
  return c.json({ user_id: id, is_curator: body.is_curator }, 200, NO_STORE);
}

/** The only way into the public list of models. A model its maker keeps private stays private: its maker shares it by link first. */
export async function setModelVisibilityHandler(c: Ctx) {
  const actor = getAuthUser(c).uid;
  const slug = c.req.param("slug") ?? "";
  let body: { visibility?: unknown; reason?: unknown } | null;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400, NO_STORE);
  }
  if (!isModelVisibility(body?.visibility)) return c.json({ error: "invalid_visibility" }, 400, NO_STORE);
  const visibility = body.visibility;
  const reason = reasonOf(body);
  if (!reason) return reasonRequired(c);

  const db = c.env.DB;
  const now = Math.floor(Date.now() / 1000);
  const [audit] = await db.batch([
    db
      .prepare(
        `INSERT INTO admin_audit (actor_user_id, action, target_kind, target_id, reason, before_json, after_json, created_at)
         SELECT ?, 'model_visibility_set', 'model', CAST(id AS TEXT), ?, json_object('visibility', visibility), json_object('visibility', ?), ?
         FROM render_models WHERE slug = ? AND visibility <> 'private'`,
      )
      .bind(actor, reason, visibility, now, slug),
    db.prepare("UPDATE render_models SET visibility = ?, updated_at = ? WHERE slug = ? AND visibility <> 'private'").bind(visibility, now, slug),
  ]);
  if ((audit.meta.changes ?? 0) === 0) {
    const kept = await db.prepare("SELECT 1 AS x FROM render_models WHERE slug = ?").bind(slug).first();
    return kept ? c.json({ error: "model_private" }, 409, NO_STORE) : c.json({ error: "model_not_found" }, 404, NO_STORE);
  }
  return c.json({ slug, visibility }, 200, NO_STORE);
}

interface AuditRow {
  id: number;
  actor_user_id: number;
  action: string;
  target_kind: string;
  target_id: string;
  reason: string;
  created_at: number;
}

export async function listAuditHandler(c: Ctx) {
  const cursor = c.req.query("cursor");
  const limitRaw = c.req.query("limit") ?? "50";
  if ((cursor !== undefined && !/^[1-9][0-9]{0,15}$/.test(cursor)) || !/^[1-9][0-9]{0,2}$/.test(limitRaw)) {
    return c.json({ error: "invalid_query" }, 400, NO_STORE);
  }
  const limit = Math.min(Number(limitRaw), 100);
  const { results } = await c.env.DB.prepare(
    `SELECT id, actor_user_id, action, target_kind, target_id, reason, created_at
     FROM admin_audit WHERE id < ? ORDER BY id DESC LIMIT ?`,
  )
    .bind(cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER, limit + 1)
    .all<AuditRow>();
  const rows = results.slice(0, limit);
  return c.json({ rows, next_cursor: results.length > limit ? String(rows[rows.length - 1]!.id) : null }, 200, NO_STORE);
}
