// Maker-side admin writes and their audit log (REL-606 #97).
//   POST /v1/internal/users/:id/curator   {is_curator, reason}
//   GET  /v1/internal/audit?cursor=&limit=
// Each write and its audit row go in one D1 batch, so neither exists alone.

import type { Context } from "hono";
import type { Env } from "../types";
import { getAuthUser, type AuthVariables } from "../auth/middleware";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const NO_STORE = { "Cache-Control": "no-store" };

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
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 10 || reason.length > 500) return c.json({ error: "reason_required", min: 10, max: 500 }, 400, NO_STORE);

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
