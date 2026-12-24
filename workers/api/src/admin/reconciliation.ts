// REL-407b (#79) workbench endpoints under REL-509 (#76) requireOperator.
//   GET  /v1/admin/reconciliation             support, admin
//   POST /v1/admin/reconciliation/:id/resolve  admin (audited)
//   POST /v1/admin/reconciliation/run          admin (audited)

import { auditStatement, auditByKey, newAuditId } from "../db/audit";
import { runLedgerMatch, ledgerEnabled } from "../jobs/ledgerMatch";
import { type AdminCtx, NO_STORE, denied, gate, keyOk, nowS, primaryRole, readJson, reasonOk } from "./handlers";

const STATES = ["open", "acknowledged", "resolved"];

export async function reconciliationListHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const state = c.req.query("state") ?? "open";
  const kind = c.req.query("kind") ?? null;
  const cursor = c.req.query("cursor") ?? null;
  if (!STATES.includes(state) || (kind !== null && !/^[a-z_]{3,40}$/.test(kind)) || (cursor !== null && !/^\d{1,12}\|lm_[0-9a-f]{24}$/.test(cursor))) return c.json({ error: "invalid_query" }, 400, NO_STORE);
  const [cAt, cId] = cursor ? cursor.split("|") : [null, null];
  const rows = await db
    .prepare(
      `SELECT m.*, o.public_number, o.currency, j.seq AS job_seq FROM ledger_mismatches m
         LEFT JOIN orders o ON o.id = m.order_id LEFT JOIN production_jobs j ON j.id = m.job_id
        WHERE m.state = ? AND (? IS NULL OR m.kind = ?) AND (? IS NULL OR m.last_seen_at < ? OR (m.last_seen_at = ? AND m.id < ?))
        ORDER BY m.last_seen_at DESC, m.id DESC LIMIT 51`,
    )
    .bind(state, kind, kind, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cId)
    .all<Record<string, unknown>>();
  const list = rows.results ?? [];
  const page = list.slice(0, 50);
  const last = page[page.length - 1];
  const run = await db
    .prepare(`SELECT started_at, finished_at, state, window_start, window_end, supplier_reverse, payment_objects, supplier_objects, opened, cleared, error FROM ledger_runs ORDER BY started_at DESC LIMIT 1`)
    .first();
  // Report: open rows by kind and severity, and the last ok run.
  const byKind = await db.prepare(`SELECT kind, severity, COUNT(*) AS n FROM ledger_mismatches WHERE state = 'open' GROUP BY kind, severity ORDER BY kind`).all<{ kind: string; severity: string; n: number }>();
  const lastOk = await db.prepare(`SELECT MAX(finished_at) AS f FROM ledger_runs WHERE state = 'ok'`).first<{ f: number | null }>();
  return c.json(
    {
      items: page.map((m) => ({
        id: m.id,
        kind: m.kind,
        severity: m.severity,
        provider: m.provider,
        order_id: m.order_id,
        order_ref: m.public_number ?? null,
        currency: m.currency ?? null, // the order's; an object's own currency is in expected or actual
        job_seq: m.job_seq ?? null,
        provider_ref: m.provider_ref,
        expected: m.expected_json ? JSON.parse(m.expected_json as string) : null,
        actual: m.actual_json ? JSON.parse(m.actual_json as string) : null,
        first_seen_at: m.first_seen_at,
        last_seen_at: m.last_seen_at,
        state: m.state,
      })),
      next_cursor: list.length > 50 && last ? `${last.last_seen_at}|${last.id}` : null,
      last_run: run ?? null,
      report: { open: (byKind.results ?? []).map((r) => ({ kind: r.kind, severity: r.severity, count: r.n })), last_ok_at: lastOk?.f ?? null },
    },
    200,
    NO_STORE,
  );
}

export async function reconciliationResolveHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const op = c.get("operator");
  const id = c.req.param("id") ?? "";
  if (!/^lm_[0-9a-f]{24}$/.test(id)) return c.json({ error: "not_found" }, 404, NO_STORE);
  const body = await readJson(c);
  if (!body) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  if (!gate(c, "resolve_reconciliation")) return denied(c, "reconciliation_resolve", "reconciliation", id, body.reason);
  if (!reasonOk(body.reason)) return c.json({ error: "reason_required" }, 422, NO_STORE);
  if ((body.state !== "acknowledged" && body.state !== "resolved") || !keyOk(body.idempotency_key)) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const key = `admin:reconcile:${id}:${body.idempotency_key}`;
  const prior = await auditByKey(db, key);
  if (prior) return c.json({ audit_id: prior.id, state: JSON.parse(prior.after_json ?? "{}").state ?? null }, 200, NO_STORE);
  const m = await db.prepare(`SELECT state FROM ledger_mismatches WHERE id = ?`).bind(id).first<{ state: string }>();
  if (!m) return c.json({ error: "not_found" }, 404, NO_STORE);
  const auditId = newAuditId();
  const now = nowS();
  const { stmt } = auditStatement(db, {
    id: auditId,
    at: now,
    actorAccountId: op.accountId,
    actorRole: primaryRole(op.roles),
    action: "reconciliation_resolve",
    targetKind: "reconciliation",
    targetId: id,
    reason: (body.reason as string).trim(),
    before: { state: m.state },
    after: { state: body.state as string },
    outcome: "applied",
    idempotencyKey: key,
  });
  await db.batch([
    stmt,
    db
      .prepare(`UPDATE ledger_mismatches SET state = ?, resolved_reason = CASE WHEN ? = 'resolved' THEN 'operator' ELSE resolved_reason END, resolve_audit_id = ? WHERE id = ?`)
      .bind(body.state, body.state, auditId, id),
  ]);
  return c.json({ audit_id: auditId, state: body.state }, 200, NO_STORE);
}

export async function reconciliationRunHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const op = c.get("operator");
  const body = (await readJson(c)) ?? {};
  if (!gate(c, "resolve_reconciliation")) return denied(c, "reconciliation_run", "reconciliation", "run", body.reason);
  if (!ledgerEnabled(c.env)) return c.json({ error: "not_found" }, 404, NO_STORE);
  const ws = body.window_start;
  const we = body.window_end;
  if ((ws !== undefined && !Number.isInteger(ws)) || (we !== undefined && !Number.isInteger(we)) || (Number.isInteger(ws) && Number.isInteger(we) && (ws as number) >= (we as number)))
    return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const running = await db.prepare(`SELECT id FROM ledger_runs WHERE state IN ('running', 'partial') LIMIT 1`).first<{ id: string }>();
  if (running) return c.json({ error: "run_in_progress", run_id: running.id }, 409, NO_STORE);
  const r = await runLedgerMatch(c.env, { start: true, pageBudget: 1, window: { start: ws as number | undefined, end: we as number | undefined } });
  if (r === "run_in_progress") return c.json({ error: "run_in_progress" }, 409, NO_STORE);
  if (typeof r !== "object") return c.json({ error: "not_found" }, 404, NO_STORE);
  await auditStatement(db, { at: nowS(), actorAccountId: op.accountId, actorRole: primaryRole(op.roles), action: "reconciliation_run", targetKind: "reconciliation", targetId: r.run_id, reason: typeof body.reason === "string" && body.reason.trim().length >= 10 ? body.reason.trim().slice(0, 500) : "manual run", outcome: "applied", after: { state: r.state } }).stmt.run();
  // The first page ran inline; the */5 tick resumes the rest.
  return c.json({ run_id: r.run_id, state: r.state }, 202, NO_STORE);
}
