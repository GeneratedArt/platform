// REL-509 (#76): audit_log rows. `auditStatement` returns the INSERT for the
// caller's own D1 batch; there is deliberately no standalone write helper,
// so an audit row and the state change it records commit together.

export type AuditTargetKind = "order" | "refund" | "production_job" | "issue" | "role" | "certificate" | "reconciliation" | "support_request";
export type AuditOutcome = "requested" | "applied" | "denied" | "failed";
type Plain = Record<string, string | number | boolean | null | string[]>;

export interface AuditInput {
  id?: string;
  at: number;
  actorAccountId: string | null;
  actorRole: string;
  action: string;
  targetKind: AuditTargetKind;
  targetId: string;
  reason: string;
  before?: Plain | null;
  after?: Plain | null;
  outcome: AuditOutcome;
  idempotencyKey?: string | null;
  requestId?: string | null;
}

export function newAuditId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return "aud_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function auditStatement(db: D1Database, a: AuditInput): { id: string; stmt: D1PreparedStatement } {
  const id = a.id ?? newAuditId();
  const stmt = db
    .prepare(
      `INSERT INTO audit_log (id, at, actor_account_id, actor_role, action, target_kind, target_id, reason, before_json, after_json, outcome, idempotency_key, request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      a.at,
      a.actorAccountId,
      a.actorRole,
      a.action,
      a.targetKind,
      a.targetId,
      a.reason,
      a.before ? JSON.stringify(a.before) : null,
      a.after ? JSON.stringify(a.after) : null,
      a.outcome,
      a.idempotencyKey ?? null,
      a.requestId ?? null,
    );
  return { id, stmt };
}

export interface AuditRow {
  id: string;
  at: number;
  actor_account_id: string | null;
  actor_role: string;
  action: string;
  target_kind: AuditTargetKind;
  target_id: string;
  reason: string;
  before_json: string | null;
  after_json: string | null;
  outcome: AuditOutcome;
  idempotency_key: string | null;
}

export async function auditByKey(db: D1Database, key: string): Promise<AuditRow | null> {
  return db.prepare(`SELECT * FROM audit_log WHERE idempotency_key = ?`).bind(key).first<AuditRow>();
}
