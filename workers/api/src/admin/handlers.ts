// REL-509 (#76): operations workbench API. Every route sits behind
// requireOperator; mutating routes also behind requireAllowedOrigin.

import type { Context } from "hono";
import type { Env } from "../types";
import type { OperatorVariables } from "./access";
import { allowedActions } from "./permissions";

export type AdminCtx = Context<{ Bindings: Env; Variables: OperatorVariables }>;
export const NO_STORE = { "Cache-Control": "no-store" };

// GET /v1/admin/me
export async function adminMeHandler(c: AdminCtx) {
  const op = c.get("operator");
  return c.json({ account_id: op.accountId, roles: op.roles, allowed_actions: allowedActions(op.roles) }, 200, NO_STORE);
}

// ── shared ───────────────────────────────────────────────────────────────
import { auditStatement, auditByKey, newAuditId, type AuditTargetKind } from "../db/audit";
import { accountForEmail, newRoleId } from "../db/roles";
import { can, ROLES, type Permission, type Role } from "./permissions";

const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
export const nowS = () => Math.floor(Date.now() / 1000);

export function reasonOk(r: unknown): r is string {
  return typeof r === "string" && r.trim().length >= 10 && r.trim().length <= 500;
}
export function keyOk(k: unknown): k is string {
  return typeof k === "string" && KEY_RE.test(k);
}
export function primaryRole(roles: readonly Role[]): Role {
  return roles.includes("admin") ? "admin" : "support";
}
export async function readJson(c: AdminCtx): Promise<Record<string, unknown> | null> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// A refused action leaves one `denied` row and nothing else.
export async function denied(c: AdminCtx, action: string, targetKind: AuditTargetKind, targetId: string, reason: unknown) {
  const op = c.get("operator");
  const { id, stmt } = auditStatement(c.env.CONSUMER_DB!, {
    at: nowS(),
    actorAccountId: op.accountId,
    actorRole: primaryRole(op.roles),
    action,
    targetKind,
    targetId,
    reason: reasonOk(reason) ? reason.trim() : "(none)",
    outcome: "denied",
  });
  await stmt.run();
  return c.json({ error: "role_forbidden", audit_id: id }, 403, NO_STORE);
}

export function gate(c: AdminCtx, p: Permission): boolean {
  return can(c.get("operator").roles, p);
}

// ── POST /v1/admin/roles ─────────────────────────────────────────────────
export async function adminRolesHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const op = c.get("operator");
  const body = await readJson(c);
  if (!body) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  if (!gate(c, "manage_roles")) return denied(c, "role", "role", "unknown", body.reason);
  const { email, role, op: verb, reason, idempotency_key: key } = body;
  if (!reasonOk(reason)) return c.json({ error: "reason_required" }, 422, NO_STORE);
  if (typeof email !== "string" || !(ROLES as readonly string[]).includes(role as string) || (verb !== "grant" && verb !== "revoke") || !keyOk(key))
    return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const scoped = `admin:role:${op.accountId}:${key}`;
  const prior = await auditByKey(db, scoped);
  if (prior) {
    const a = JSON.parse(prior.after_json ?? "{}") as { role_id?: string; state?: string };
    return c.json({ audit_id: prior.id, role_id: a.role_id ?? null, state: a.state ?? null }, 200, NO_STORE);
  }
  const target = await accountForEmail(db, email);
  if (!target) return c.json({ error: "unknown_identity" }, 409, NO_STORE);
  const now = nowS();
  const active = await db
    .prepare(`SELECT id FROM roles WHERE account_id = ? AND role = ? AND revoked_at IS NULL`)
    .bind(target, role)
    .first<{ id: string }>();
  const base = { at: now, actorAccountId: op.accountId, actorRole: primaryRole(op.roles), action: `role_${verb}`, targetKind: "role" as const, reason: (reason as string).trim(), idempotencyKey: scoped, requestId: c.req.header("cf-ray") ?? null };

  if (verb === "grant") {
    if (active) {
      const { id, stmt } = auditStatement(db, { ...base, targetId: active.id, before: { role: role as string, state: "active" }, after: { role: role as string, state: "active", role_id: active.id }, outcome: "applied" });
      await stmt.run();
      return c.json({ audit_id: id, role_id: active.id, state: "active" }, 200, NO_STORE);
    }
    const roleId = newRoleId();
    const { id, stmt } = auditStatement(db, { ...base, targetId: roleId, before: { role: role as string, state: "none" }, after: { role: role as string, state: "active", role_id: roleId }, outcome: "applied" });
    await db.batch([
      stmt,
      db.prepare(`INSERT INTO roles (id, account_id, role, granted_by, granted_at, grant_audit_id) VALUES (?, ?, ?, ?, ?, ?)`).bind(roleId, target, role, op.accountId, now, id),
    ]);
    return c.json({ audit_id: id, role_id: roleId, state: "active" }, 200, NO_STORE);
  }

  if (!active) return c.json({ error: "invalid_state" }, 409, NO_STORE);
  // The last active admin cannot be revoked; the guard is in the UPDATE too,
  // so two parallel revokes cannot both pass.
  const id = newAuditId();
  const upd = db
    .prepare(
      `UPDATE roles SET revoked_at = ?, revoked_by = ?, revoke_audit_id = ?
        WHERE id = ? AND revoked_at IS NULL
          AND (role <> 'admin' OR (SELECT COUNT(*) FROM roles WHERE role = 'admin' AND revoked_at IS NULL) > 1)`,
    )
    .bind(now, op.accountId, id, active.id);
  // Audit only if the update applies: insert the audit row conditionally.
  const cond = db
    .prepare(
      `INSERT INTO audit_log (id, at, actor_account_id, actor_role, action, target_kind, target_id, reason, before_json, after_json, outcome, idempotency_key, request_id)
       SELECT ?, ?, ?, ?, ?, 'role', ?, ?, ?, ?, 'applied', ?, ?
        WHERE EXISTS (SELECT 1 FROM roles WHERE id = ? AND revoke_audit_id = ?)`,
    )
    .bind(id, now, op.accountId, base.actorRole, base.action, active.id, base.reason, JSON.stringify({ role, state: "active" }), JSON.stringify({ role, state: "revoked", role_id: active.id }), scoped, base.requestId, active.id, id);
  const res = await db.batch([upd, cond]);
  if ((res[0].meta.changes ?? 0) === 0) return c.json({ error: "last_admin" }, 409, NO_STORE);
  return c.json({ audit_id: id, role_id: active.id, state: "revoked" }, 200, NO_STORE);
}
