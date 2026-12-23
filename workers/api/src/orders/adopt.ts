// Finds a supplier order this database has forgotten (#79, #80).
//
// A D1 restore rewinds a job to `queued` or `held` while its order at the
// supplier stays. Job ids are derived from the order (db/orders jobIdFor), so
// the lost order still carries this job's reference. Asked before anything
// that would treat the job as never sent: a cancel with a refund, closing the
// job, the attention deadline. submitJob does its own lookup.

import type { Env } from "../types";
import { attachLostOrder } from "../suppliers/jobs";
import { advanceOrderStatus } from "./status";
import { commerceAlert } from "../lib/commerceLog";

/**
 * `none`: nothing at the supplier, or nothing can be yet. A hold that still
 * runs does not prove that: after a restore to before the payment the order is
 * claimed again with a new hold, and its print may be out already. Only an
 * order younger than one hold cannot have been sent in an earlier history.
 * `live`: found and stored on the job. `unknown`: no answer, or several.
 */
export async function adoptLostOrder(env: Env, orderId: string, jobId: string, now = Math.floor(Date.now() / 1000)): Promise<"none" | "live" | "unknown"> {
  const db = env.CONSUMER_DB!;
  const j = await db
    .prepare(
      `SELECT j.state, j.supplier_order_id, COALESCE(f.hold_until, o.paid_at, 0) AS due, o.created_at AS ordered, COALESCE(o.paid_at, 0) AS paid FROM production_jobs j JOIN orders o ON o.id = j.order_id
         LEFT JOIN job_fulfilment f ON f.job_id = j.id WHERE j.id = ?`,
    )
    .bind(jobId)
    .first<{ state: string; supplier_order_id: string | null; due: number; ordered: number; paid: number }>();
  if (!j || j.supplier_order_id || !["queued", "held"].includes(j.state)) return "none";
  if (j.due > now && now < j.ordered + (j.due - j.paid)) return "none";
  const r = await attachLostOrder(env, jobId, now);
  if (r === "live") {
    commerceAlert("supplier_order_recovered", { order_id: orderId, job_id: jobId });
    const by = { kind: "workflow" as const, ref: jobId };
    for (const to of ["in_hold", "submitting", "in_production"] as const) await advanceOrderStatus(env, orderId, to, by, { code: "supplier_order_recovered" });
  }
  return r;
}
