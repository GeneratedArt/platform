// REL-604b (GeneratedArt/platform#81): collectors for the rules whose source
// is a commerce table. Each returns counts and ages only, never a row, an id,
// an order number or an amount, so an alert body cannot carry one. A table
// that does not exist on this database reports `unavailable` (null); any
// other error propagates, so evaluateAlerts records the rule as failed.
//
//   W3 sweeper_repaired_paid_claim  sweeper_runs.unclaimed_repaired in the last 30 min
//   W4 paid_unfulfillable           orders in status paid_unfulfillable
//   S1 paid_without_job             paid or in-hold orders whose job is still queued, aged from the payment or,
//                                   when a held job was resubmitted (#67), from that moment
//                                   (the claim inserts the job with the order, so "no job started" is a
//                                   job still queued; a held job is needs_attention, which S4 covers)
//   S2 job_stuck_submitting         production_jobs in submitting, aged from updated_at
//   S3 production_overdue           production_jobs in submitted or in_production, aged from updated_at
//   S4 needs_attention_stale        open order_attention rows, aged from opened_at
//   S5 workflow_errored             jobs whose last Workflow run failed (orders/workflow.errors.ts), for an
//                                   order that is not finished (FINISHED_SQL); after a lost dispute, also
//                                   while a print is still on its way
//   R1 refund_failed                the refund-failed queue: orders in that status, or with a failed refund
//                                   that no later refund of the same payment covers
//   R2 refund_pending_long          refunds in state created or pending, aged from created_at
//   R3 dispute_opened               open disputes, with hours until the earliest due_by
import type { Env } from "../types";
import type { Sample } from "./alertRules";
import { REFUND_FAILED_OPEN_SQL } from "../db/orders";
import { FINISHED_SQL } from "../orders/state";
import { WORKFLOW_ERRORED } from "../orders/workflow.errors";

export type TableSource =
  | "sweeper_repaired" | "paid_unfulfillable" | "paid_without_job" | "jobs_submitting" | "jobs_in_production"
  | "attention_open" | "workflows_errored" | "refunds_failed" | "refunds_pending" | "disputes_open";

export const SWEEPER_REPAIR_WINDOW_S = 30 * 60;

type Db = NonNullable<Env["CONSUMER_DB"]>;

function missingTable(e: unknown): boolean {
  return /no such table/i.test(String((e as Error)?.message ?? e));
}

async function count(db: Db, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await db.prepare(sql).bind(...binds).first<{ n: number | null }>();
  return Number(row?.n ?? 0);
}

async function ages(db: Db, sql: string, ...binds: unknown[]): Promise<number[]> {
  const { results } = await db.prepare(sql).bind(...binds).all<{ age: number }>();
  return (results ?? []).map((r) => Math.max(0, Number(r.age)));
}

const READERS: Record<TableSource, (db: Db, now: number) => Promise<Sample>> = {
  sweeper_repaired: async (db, now) => ({
    count: await count(db, "SELECT COALESCE(SUM(unclaimed_repaired), 0) AS n FROM sweeper_runs WHERE started_at >= ?", now - SWEEPER_REPAIR_WINDOW_S),
  }),
  paid_unfulfillable: async (db) => ({ count: await count(db, "SELECT COUNT(*) AS n FROM orders WHERE status = 'paid_unfulfillable'") }),
  paid_without_job: async (db, now) => ({
    ages: await ages(db,
      `SELECT ? - MAX(o.paid_at, j.updated_at) AS age FROM orders o JOIN production_jobs j ON j.order_id = o.id
        WHERE o.status IN ('paid', 'in_hold') AND o.paid_at IS NOT NULL AND j.state = 'queued'`, now),
  }),
  jobs_submitting: async (db, now) => ({ ages: await ages(db, "SELECT ? - updated_at AS age FROM production_jobs WHERE state = 'submitting'", now) }),
  jobs_in_production: async (db, now) => ({ ages: await ages(db, "SELECT ? - updated_at AS age FROM production_jobs WHERE state IN ('submitted', 'in_production')", now) }),
  attention_open: async (db, now) => ({ ages: await ages(db, "SELECT ? - opened_at AS age FROM order_attention WHERE resolved_at IS NULL", now) }),
  workflows_errored: async (db) => ({
    count: await count(db,
      `SELECT COUNT(*) AS n FROM job_fulfilment f JOIN orders o ON o.id = f.order_id JOIN production_jobs j ON j.id = f.job_id
        WHERE f.end_reason = ? AND f.ended_at IS NULL AND NOT (${FINISHED_SQL} AND (o.status <> 'disputed' OR j.state IN ('delivered', 'cancelled', 'failed')))`,
      WORKFLOW_ERRORED),
  }),
  refunds_failed: async (db) => ({ count: await count(db, `SELECT COUNT(*) AS n FROM orders o WHERE ${REFUND_FAILED_OPEN_SQL}`) }),
  refunds_pending: async (db, now) => ({ ages: await ages(db, "SELECT ? - created_at AS age FROM refunds WHERE state IN ('created', 'pending')", now) }),
  disputes_open: async (db, now) => {
    const row = await db.prepare("SELECT COUNT(*) AS n, MIN(due_by) AS due FROM disputes WHERE closed_at IS NULL").first<{ n: number; due: number | null }>();
    const n = Number(row?.n ?? 0);
    const sample: Sample = { count: n };
    if (n > 0 && row?.due != null) sample.due_in_h = Math.max(0, Math.floor((Number(row.due) - now) / 3600));
    return sample;
  },
};

/** A collector for one table source: null when the database or the table is absent. */
export function tableCollector(source: TableSource) {
  return async (env: Env, now: number): Promise<Sample | null> => {
    if (!env.CONSUMER_DB) return null;
    try {
      return await READERS[source](env.CONSUMER_DB, now);
    } catch (e) {
      if (missingTable(e)) return null;
      throw e;
    }
  };
}
