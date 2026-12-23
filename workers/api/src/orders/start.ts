// startOrderWorkflow (REL-503 #63). Records job_fulfilment (hold_until =
// paid_at + ORDER_HOLD_MINUTES for job 1, created_at for a reprint), then
// starts the Workflow instance with id = job id. Fails closed without the
// binding: the sweeper (#64) reports queued jobs that never started.

import type { Env } from "../types";
import { holdSeconds } from "./steps";

export class WorkflowStartError extends Error {
  constructor(readonly code: "workflow_unconfigured" | "workflow_disabled" | "job_not_found") {
    super(code);
    this.name = "WorkflowStartError";
  }
}

export interface WorkflowInstanceHandle {
  status(): Promise<{ status: string }>;
  restart(): Promise<void>;
  sendEvent(event: { type: string; payload: { job_id: string } }): Promise<void>;
}
export interface WorkflowBinding {
  create(opts: { id: string; params: { order_id: string; job_id: string } }): Promise<unknown>;
  get?(id: string): Promise<WorkflowInstanceHandle>;
}

export async function recordFulfilment(env: Env, jobId: string): Promise<{ order_id: string; instance_id: string } | null> {
  const db = env.CONSUMER_DB!;
  const j = await db
    .prepare(`SELECT pj.id, pj.order_id, pj.seq, pj.created_at, o.paid_at FROM production_jobs pj JOIN orders o ON o.id = pj.order_id WHERE pj.id = ?`)
    .bind(jobId)
    .first<{ id: string; order_id: string; seq: number; created_at: number; paid_at: number | null }>();
  if (!j) return null;
  const base = j.seq === 1 ? (j.paid_at ?? j.created_at) + holdSeconds(env) : j.created_at;
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(`INSERT OR IGNORE INTO job_fulfilment (job_id, order_id, hold_until, workflow_instance_id, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(j.id, j.order_id, base, j.id, now)
    .run();
  const row = await db.prepare(`SELECT workflow_instance_id FROM job_fulfilment WHERE job_id = ?`).bind(j.id).first<{ workflow_instance_id: string }>();
  return { order_id: j.order_id, instance_id: row!.workflow_instance_id };
}

export async function startOrderWorkflow(env: Env, jobId: string): Promise<"started" | "exists"> {
  // The record comes first, so the sweeper (#64) and the inline driver see
  // the job even when the binding is missing or starts are switched off.
  const rec = await recordFulfilment(env, jobId);
  if (!rec) throw new WorkflowStartError("job_not_found");
  if (env.ORDER_WORKFLOW_ENABLED === "0") throw new WorkflowStartError("workflow_disabled");
  const binding = env.ORDER_WORKFLOW as WorkflowBinding | undefined;
  if (!binding) throw new WorkflowStartError("workflow_unconfigured");
  try {
    await binding.create({ id: rec.instance_id, params: { order_id: rec.order_id, job_id: jobId } });
  } catch (e) {
    if (/already exists|duplicate/i.test((e as Error).message)) return "exists";
    throw e;
  }
  await env.CONSUMER_DB!.prepare(`UPDATE job_fulfilment SET workflow_started_at = COALESCE(workflow_started_at, ?) WHERE job_id = ?`).bind(Math.floor(Date.now() / 1000), jobId).run();
  return "started";
}
