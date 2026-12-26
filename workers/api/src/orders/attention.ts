// Exception recovery and expiry (REL-506a #67).
//
// An order the supplier paused, refused for an address or asset problem, or
// whose master is unavailable is not a terminal failure: it moves to
// needs_attention with one open order_attention row and a deadline. It
// leaves by one recorded resolution: a corrected address and resubmission,
// a reprint as job seq+1, or a refund. Past the deadline the order is
// refunded automatically (after a live supplier order is cancelled and the
// cancel confirmed). A second openAttention for the same order changes
// nothing (one open row per order). No address, reason text or token is
// logged.

import { orderLines, unrefundedLines } from "../db/orderLines";
import { notificationStatement } from "../notify/outbox";
import { dedupeKey } from "../notify/kinds";
import type { Env } from "../types";
import { findOrder, findSnapshot, jobIdFor, newId, type OrderRow, type RefundRow } from "../db/orders";
import { alert } from "../lib/alerts";
import { emit } from "../analytics/emit";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { isAllowed, transitionStatements, type ActorKind, type OrderStatus } from "./state";
import { startOrderWorkflow, WorkflowStartError } from "./start";
import { JOB_NOT_SHIPPED, openCancellation, requestCancel } from "./cancel";
import { adoptLostOrder } from "./adopt";
import { reconcileSubmitting } from "../suppliers/jobs";
import { autoRefund, backToOthers, partOfOrder } from "./failsafe";
import { refundableMinor, requestRefund, RefundError, lineRefund } from "./refunds";
import { hasOpenDispute } from "./disputes";
import type { ShipTo } from "../quotes/address";

export type AttentionReason = "address" | "supplier_hold" | "asset" | "master_unavailable" | "other";
export type Resolution = "resubmitted" | "reprinted" | "refunded" | "auto_refunded" | "cleared";

export interface AttentionRow {
  id: string;
  order_id: string;
  job_id: string | null;
  reason: AttentionReason;
  detail_code: string | null;
  opened_at: number;
  deadline_at: number;
  resolved_at: number | null;
  resolution: Resolution | null;
  action_id: string | null;
  address_key: string | null;
  address_tries: number;
  blocked_at: number | null;
}
interface JobRow { id: string; order_id: string; seq: number; state: string; supplier_order_id: string | null; address_seq: number }

const nowS = () => Math.floor(Date.now() / 1000);
const HOUR = 3600;
export const attentionHours = (env: Env) => {
  const n = Number(env.ATTENTION_AUTO_REFUND_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 120;
};

export class AttentionError extends Error {
  constructor(readonly code: "no_action_needed" | "invalid_state" | "not_found", readonly detail?: string) {
    super(code);
    this.name = "AttentionError";
  }
}

export const openAttentionRow = (db: D1Database, orderId: string) =>
  db.prepare(`SELECT * FROM order_attention WHERE order_id = ? AND resolved_at IS NULL`).bind(orderId).first<AttentionRow>();
const readJob = (db: D1Database, id: string) =>
  db.prepare(`SELECT id, order_id, seq, state, supplier_order_id, address_seq FROM production_jobs WHERE id = ?`).bind(id).first<JobRow>();
const activeJob = (db: D1Database, orderId: string) =>
  db.prepare(`SELECT id, order_id, seq, state, supplier_order_id, address_seq FROM production_jobs WHERE order_id = ? AND state NOT IN ('delivered', 'cancelled', 'failed')`).bind(orderId).first<JobRow>();
const latestJob = (db: D1Database, orderId: string) =>
  db.prepare(`SELECT id, order_id, seq, state, supplier_order_id, address_seq FROM production_jobs WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(orderId).first<JobRow>();

// Moves the order through `path` (each step an allowed transition) with
// `extra` statements in the same batch; retries a stale version.
async function moveThrough(db: D1Database, orderId: string, path: (o: OrderRow) => OrderStatus[], actor: { kind: ActorKind; ref?: string | null }, extra: () => D1PreparedStatement[] = [] as never, detail?: Record<string, string | number | boolean | null>): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    const o = await findOrder(db, orderId);
    if (!o) return false;
    const steps = path(o);
    const now = nowS();
    const stmts: D1PreparedStatement[] = [];
    let from = o.status;
    let v = o.version;
    for (const to of steps) {
      if (!isAllowed(from, to)) return false;
      stmts.push(...transitionStatements(db, { orderId, from, to, version: v, actor, detail, now }));
      from = to;
      v++;
    }
    const more = typeof extra === "function" ? extra() : [];
    if (!stmts.length && !more.length) return true;
    const res = await db.batch([...stmts, ...more]);
    if (!stmts.length || (res[0].meta.changes ?? 0) === 1) return true;
  }
  return false;
}

// ── open ────────────────────────────────────────────────────────────────────
export async function openAttention(env: Env, orderId: string, jobId: string | null, reason: AttentionReason, detailCode: string | null = null, now = nowS()): Promise<"opened" | "exists" | "not_found"> {
  const db = env.CONSUMER_DB!;
  if (await openAttentionRow(db, orderId)) return "exists";
  const o = await findOrder(db, orderId);
  if (!o) return "not_found";
  if (o.status !== "needs_attention" && isAllowed(o.status, "needs_attention")) {
    await moveThrough(db, orderId, (x) => (x.status === "needs_attention" || !isAllowed(x.status, "needs_attention") ? [] : ["needs_attention"]), { kind: "workflow", ref: jobId }, undefined, { code: detailCode ?? reason });
  }
  try {
    const attId = newId("att");
    const ins = db
      .prepare(`INSERT INTO order_attention (id, order_id, job_id, reason, detail_code, opened_at, deadline_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(attId, orderId, jobId, reason, detailCode, now, now + attentionHours(env) * HOUR);
    // #84: only an address problem needs the customer's action.
    if (reason === "address") await db.batch([ins, notificationStatement(db, { orderId, kind: "order_issue_action_needed", dedupeKey: dedupeKey.issue_action_needed(orderId, attId), now }, { sql: "EXISTS (SELECT 1 FROM order_attention WHERE id = ?)", binds: [attId] })]);
    else await ins.run();
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message)) return "exists";
    throw e;
  }
  await alert(env, { key: `order_needs_attention:${orderId}`, severity: "warn", summary: "order_needs_attention", fields: { order_id: orderId, job_id: jobId, check: reason } });
  emit(env, "order_issue", { type: reason === "address" ? "address" : reason === "supplier_hold" ? "supplier_hold" : "other" });
  commerceLog("attention_opened", { order_id: orderId, job_id: jobId, reason }, "warn");
  return "opened";
}

async function resolve(db: D1Database, att: AttentionRow, resolution: Resolution, actionId: string | null, now: number, extra: Partial<{ address_key: string }> = {}): Promise<boolean> {
  const r = await db
    .prepare(`UPDATE order_attention SET resolved_at = ?, resolution = ?, action_id = COALESCE(?, action_id), address_key = COALESCE(?, address_key) WHERE id = ? AND resolved_at IS NULL`)
    .bind(now, resolution, actionId, extra.address_key ?? null, att.id)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

// Starts a (re)queued job under a fresh Workflow instance id: the earlier
// instance for this job id has ended. Without a binding the sweeper (#64)
// or the inline driver picks the job up.
async function restart(env: Env, jobId: string, suffix: string, now: number): Promise<void> {
  const db = env.CONSUMER_DB!;
  await db.prepare(`UPDATE job_fulfilment SET workflow_instance_id = ?, workflow_started_at = NULL, ended_at = NULL, end_reason = NULL, updated_at = ? WHERE job_id = ?`).bind(`${jobId}-${suffix}`, now, jobId).run();
  try {
    await startOrderWorkflow(env, jobId);
  } catch (e) {
    if (!(e instanceof WorkflowStartError)) throw e;
    commerceLog("attention_restart_deferred", { job_id: jobId, code: e.code });
  }
}

// ── resubmit (customer address fix or operator) ─────────────────────────────
export async function resubmit(env: Env, orderId: string, opts: { address?: ShipTo; by: "customer" | "ops"; actionId?: string | null; addressKey?: string }, now = nowS()): Promise<{ status: OrderStatus }> {
  const db = env.CONSUMER_DB!;
  const att = await openAttentionRow(db, orderId);
  if (!att || !att.job_id) throw new AttentionError("no_action_needed");
  const job = (await readJob(db, att.job_id))!;
  if (job.supplier_order_id) throw new AttentionError("invalid_state", "supplier_order_live"); // the paused-order path needs the supplier's update action (#25)
  if (job.state !== "held" && job.state !== "failed") throw new AttentionError("invalid_state", `job_${job.state}`);
  const stmts: D1PreparedStatement[] = [];
  let addressSeq = job.address_seq;
  if (opts.address) {
    const max = await db.prepare(`SELECT MAX(seq) m FROM order_addresses WHERE order_id = ?`).bind(orderId).first<{ m: number }>();
    addressSeq = (max?.m ?? 1) + 1;
    stmts.push(
      db.prepare(`INSERT INTO order_addresses (order_id, seq, ship_to_json, reason, actor, created_at) VALUES (?, ?, ?, 'address_fix', ?, ?)`).bind(orderId, addressSeq, JSON.stringify(opts.address), opts.by, now),
    );
  }
  stmts.push(
    db.prepare(`UPDATE production_jobs SET state = 'queued', address_seq = ?, last_error_code = NULL, updated_at = ? WHERE id = ? AND state IN ('held', 'failed') AND supplier_order_id IS NULL`).bind(addressSeq, now, job.id),
    db.prepare(`UPDATE order_attention SET resolved_at = ?, resolution = 'resubmitted', action_id = ?, address_key = ? WHERE id = ? AND resolved_at IS NULL`).bind(now, opts.actionId ?? null, opts.addressKey ?? null, att.id),
  );
  const ok = await moveThrough(db, orderId, (o) => (o.status === "needs_attention" ? ["in_hold"] : []), { kind: opts.by === "customer" ? "customer" : "ops", ref: att.id }, () => stmts, { code: "resubmitted" });
  if (!ok) throw new AttentionError("invalid_state", "order_changed");
  commerceLog("attention_resolved", { order_id: orderId, job_id: job.id, outcome: "resubmitted", source: opts.by });
  await restart(env, job.id, att.id, now); // one instance per resubmission: the address may be unchanged
  return { status: (await findOrder(db, orderId))!.status };
}

// ── reprint (operator) ──────────────────────────────────────────────────────
// `lineNos`: print only these lines again (#89). Without it, every line that
// has not been refunded.
export async function createReprintJob(env: Env, orderId: string, actionKey: string, now = nowS(), lineNos?: number[]): Promise<{ id: string; seq: number; kind: "reprint" }> {
  const db = env.CONSUMER_DB!;
  if (await activeJob(db, orderId)) throw new AttentionError("invalid_state", "job_active");
  const last = await latestJob(db, orderId);
  if (!last) throw new AttentionError("invalid_state", "no_job");
  const o = (await findOrder(db, orderId))!;
  if (o.status === "disputed" || ["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"].includes(o.status)) throw new AttentionError("invalid_state", `order_${o.status}`);
  const left = await unrefundedLines(db, orderId);
  const lines = lineNos ? left.filter((l) => lineNos.includes(l.line_no)) : left;
  if (!lines.length || (lineNos && lines.length !== new Set(lineNos).size)) throw new AttentionError("invalid_state", "line_not_printable");
  const id = await jobIdFor(orderId, last.seq + 1);
  const snap = (await findSnapshot(db, orderId))!;
  const att = await openAttentionRow(db, orderId);
  const ok = await moveThrough(
    db,
    orderId,
    (x) => (x.status === "needs_attention" ? ["in_hold"] : ["needs_attention", "in_hold"]),
    { kind: "ops", ref: actionKey },
    () => [
      db
        .prepare(
          `INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, address_seq, created_by, action_idempotency_key, created_at, updated_at)
           VALUES (?, ?, ?, 'reprint', 'queued', ?, ?, 'ops', ?, ?, ?)`,
        )
        .bind(id, orderId, last.seq + 1, snap.supplier, last.address_seq, actionKey, now, now),
      ...(lineNos ? [db.prepare(`DELETE FROM production_job_lines WHERE job_id = ? AND order_line_id NOT IN (${lines.map(() => "?").join(", ")})`).bind(id, ...lines.map((l) => l.id))] : []),
      ...(att ? [db.prepare(`UPDATE order_attention SET resolved_at = ?, resolution = 'reprinted', action_id = ? WHERE id = ? AND resolved_at IS NULL`).bind(now, actionKey, att.id)] : []),
      notificationStatement(db, { orderId, kind: "order_reprint_started", dedupeKey: dedupeKey.reprint_started(orderId, last.seq + 1), now }, { sql: "EXISTS (SELECT 1 FROM production_jobs WHERE id = ?)", binds: [id] }),
    ],
    { code: "reprint" },
  );
  if (!ok) throw new AttentionError("invalid_state", "order_changed");
  await restart(env, id, "p", now);
  commerceLog("reprint_created", { order_id: orderId, job_id: id, count: last.seq + 1 });
  return { id, seq: last.seq + 1, kind: "reprint" };
}

// One line (#89): what it cost. The last one left takes the shipping with it
// (no lineId, no amount), so an order with nothing to print is refunded in full.
export async function lineToRefund(db: D1Database, orderId: string, lineNo: number): Promise<{ prior?: RefundRow; lineId?: string; amountMinor?: number }> {
  const line = (await orderLines(db, orderId)).find((l) => l.line_no === lineNo);
  if (!line) throw new AttentionError("invalid_state", "line_unknown");
  const prior = await lineRefund(db, line.id);
  if (prior) return { prior };
  const others = (await unrefundedLines(db, orderId)).some((l) => l.id !== line.id);
  return others ? { lineId: line.id, amountMinor: line.quantity * line.unit_amount_minor } : {};
}

// ── operator refund ─────────────────────────────────────────────────────────
// A full refund cancels the print first (through #66): the job is locked
// before it is submitted, or the supplier confirms the cancel. The operator
// can set without_supplier_cancel, with a reason, for a known supplier order.
// A partial refund leaves the print alone.
export async function opsRefund(env: Env, orderId: string, input: { amountMinor?: number; lineNo?: number; withoutSupplierCancel?: boolean; operator: string; actionKey: string }, now = nowS()): Promise<{ result: string; refund_id?: string }> {
  const db = env.CONSUMER_DB!;
  const o = (await findOrder(db, orderId))!;
  if (o.status === "disputed" || (await hasOpenDispute(db, orderId))) throw new AttentionError("invalid_state", "dispute_open");
  const remaining = await refundableMinor(db, o);
  const line = input.lineNo === undefined ? null : await lineToRefund(db, orderId, input.lineNo);
  if (line?.prior) return { result: "refund_requested", refund_id: line.prior.id };
  const amount = line?.amountMinor ?? input.amountMinor ?? remaining;
  if (!Number.isInteger(amount) || amount <= 0 || amount > remaining) throw new AttentionError("invalid_state", "amount_exceeds_remaining");
  const job = await activeJob(db, orderId);
  const cancelFirst = !!job && (job.supplier_order_id ? !input.withoutSupplierCancel : JOB_NOT_SHIPPED.has(job.state));
  if (amount === remaining && cancelFirst) {
    const r = await requestCancel(env, orderId, "ops", `ops:${input.actionKey}`, "ops", now);
    if (r.outcome === "cancelled" && r.refund?.state === "refund_failed") throw new AttentionError("invalid_state", "refund_failed"); // cancelled, still owed: in the refund queue
    if (r.outcome === "cancelled") {
      const att = await openAttentionRow(db, orderId);
      if (att) await resolve(db, att, "refunded", input.actionKey, now);
      // "cancelled": the supplier had the order. Without one it is just the refund.
      const refundId = (await openCancellation(db, orderId))?.refund_id;
      return { result: job.supplier_order_id ? "cancelled_and_refunded" : "refund_requested", ...(refundId ? { refund_id: refundId } : {}) };
    }
    if (r.outcome === "cancel_pending") return { result: "supplier_cancel_pending" }; // refunded once it settles
    throw new AttentionError("invalid_state", `supplier_cancel_${r.outcome === "refused" ? r.reason : r.outcome}`);
  }
  let row;
  try {
    row = await requestRefund(env, { orderId, amountMinor: amount, reason: "ops", requestedBy: `ops:${input.operator}`.slice(0, 60), dedupeKey: `ops:${input.actionKey}`, orderLineId: line?.lineId ?? null });
  } catch (e) {
    if (e instanceof RefundError) throw new AttentionError("invalid_state", e.code);
    throw e;
  }
  // Stopped or refused at once: say so, never "requested".
  if (row.state === "failed") throw new AttentionError("invalid_state", row.failure_code ?? "refund_failed");
  if (amount === remaining) {
    // A full refund closes a refused job that never reached the supplier.
    if (job && !job.supplier_order_id) await db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state = 'failed'`).bind(now, job.id).run();
    const att = await openAttentionRow(db, orderId);
    if (att) await resolve(db, att, "refunded", input.actionKey, now);
  }
  return { result: "refund_requested", refund_id: row.id };
}

export async function closeJob(env: Env, orderId: string, now = nowS()): Promise<{ result: string }> {
  const db = env.CONSUMER_DB!;
  const job = await activeJob(db, orderId);
  if (!job || job.supplier_order_id || !["queued", "held"].includes(job.state)) throw new AttentionError("invalid_state", "no_closable_job");
  const lost = await adoptLostOrder(env, orderId, job.id, now);
  if (lost !== "none") throw new AttentionError("invalid_state", lost === "live" ? "supplier_order_live" : "supplier_unavailable");
  const r = await db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state IN ('queued', 'held') AND supplier_order_id IS NULL`).bind(now, job.id).run();
  if ((r.meta.changes ?? 0) === 0) throw new AttentionError("invalid_state", "no_closable_job"); // submitted meanwhile
  // A paid order without a job needs a reprint or a refund: give it a deadline.
  await moveThrough(db, orderId, (x) => (x.status === "paid" ? ["in_hold"] : []), { kind: "ops", ref: job.id });
  await openAttention(env, orderId, job.id, "other", "job_closed", now);
  return { result: "job_closed" };
}

export async function extendDeadline(env: Env, orderId: string, hours: number): Promise<{ result: string; deadline_at: number }> {
  const db = env.CONSUMER_DB!;
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) throw new AttentionError("invalid_state", "hours_out_of_range");
  const att = await openAttentionRow(db, orderId);
  if (!att) throw new AttentionError("no_action_needed");
  const deadline = att.deadline_at + hours * HOUR;
  await db.prepare(`UPDATE order_attention SET deadline_at = ?, blocked_at = NULL WHERE id = ? AND resolved_at IS NULL`).bind(deadline, att.id).run();
  return { result: "deadline_extended", deadline_at: deadline };
}

// ── deadline (5-minute cron) ────────────────────────────────────────────────
export async function expireAttention(env: Env, now = nowS(), limit = 20): Promise<Record<string, number>> {
  const db = env.CONSUMER_DB;
  if (!db) return {};
  const rows = await db.prepare(`SELECT * FROM order_attention WHERE resolved_at IS NULL AND deadline_at <= ? ORDER BY deadline_at LIMIT ?`).bind(now, limit).all<AttentionRow>();
  const out: Record<string, number> = { auto_refunded: 0, cleared: 0, pending: 0, blocked: 0 };
  const block = async (att: AttentionRow) => {
    if (!att.blocked_at) {
      await db.prepare(`UPDATE order_attention SET blocked_at = ? WHERE id = ?`).bind(now, att.id).run();
      await alert(env, { key: `attention_deadline_blocked:${att.order_id}`, severity: "page", summary: "attention_deadline_blocked", fields: { order_id: att.order_id, job_id: att.job_id } });
    }
    out.blocked++;
  };
  const one = async (att: AttentionRow) => {
    let job = att.job_id ? await readJob(db, att.job_id) : null;
    if (job && (job.state === "shipped" || job.state === "delivered")) {
      await resolve(db, att, "cleared", null, now);
      out.cleared++;
      return;
    }
    if (job?.state === "submitting" && !job.supplier_order_id) {
      // The create was lost, or the supplier holds more than one order: no
      // refund until we know that nothing will be printed.
      const at = await reconcileSubmitting(env, job.id, now);
      if (at === "unknown") return block(att);
      job = await readJob(db, job.id);
    }
    if (job && !job.supplier_order_id) {
      const lost = await adoptLostOrder(env, att.order_id, job.id, now);
      if (lost === "unknown") return block(att);
      if (lost === "live") job = await readJob(db, job.id);
    }
    if (job?.supplier_order_id && !["cancelled", "failed"].includes(job.state)) {
      // Cancelling would close, and pay back, the prints the buyer already has.
      if (await partOfOrder(db, att.order_id, job.id)) return block(att);
      const r = await requestCancel(env, att.order_id, "system", `attn:${att.id}:${att.deadline_at}`, null, now); // one try per deadline: an extended one asks again
      if (r.outcome === "refused") return block(att);
      if (r.outcome !== "cancelled") {
        out.pending++;
        return;
      }
    } else if (job && ["queued", "held"].includes(job.state)) {
      await db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state IN ('queued', 'held') AND supplier_order_id IS NULL`).bind(now, job.id).run();
    }
    const res = await autoRefund(env, att.order_id, "attention_timeout", att.job_id ?? `order:${att.order_id}`);
    if (res === "blocked") {
      out.blocked++;
      return;
    }
    await resolve(db, att, "auto_refunded", null, now);
    if (att.job_id) await backToOthers(env, att.order_id, att.job_id);
    commerceLog("attention_resolved", { order_id: att.order_id, job_id: att.job_id, outcome: "auto_refunded" });
    out.auto_refunded++;
  };
  for (const att of rows.results ?? []) {
    // One bad row must not keep the rows behind it past their deadline.
    try {
      await one(att);
    } catch (e) {
      out.errors = (out.errors ?? 0) + 1;
      commerceAlert("attention_expiry_failed", { order_id: att.order_id, code: (e as { code?: string }).code ?? "error" });
    }
  }
  return out;
}

// A supplier hold that the supplier itself lifted (seen on re-fetch).
export async function clearSupplierHold(env: Env, orderId: string, now = nowS()): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  const att = await openAttentionRow(db, orderId);
  if (!att || att.reason !== "supplier_hold") return false;
  return resolve(db, att, "cleared", null, now);
}

// GET /v1/orders/:id additions (#67).
export async function attentionView(env: Env, orderId: string): Promise<{ reason: AttentionReason; cause: "refused" | "mismatch" | null; deadline_at: number } | null> {
  const a = await openAttentionRow(env.CONSUMER_DB!, orderId);
  // An address the print partner refused, or one we did not send because another was typed on the payment page.
  const cause = a?.detail_code === "rejected_address" ? "refused" : a?.detail_code === "address_mismatch" ? "mismatch" : null;
  return a ? { reason: a.reason, cause, deadline_at: a.deadline_at } : null;
}
