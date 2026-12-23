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
    if (/already[ _]exists|duplicate/i.test((e as Error).message)) return "exists";
    throw e;
  }
  await markStarted(env, jobId);
  return "started";
}

// Instance states in which the platform still runs, or will run, the steps.
const ALIVE = new Set(["queued", "running", "waiting", "waitingForPause", "paused"]);

/**
 * A job that is still queued although its instance exists. The instance may be
 * alive; or it has finished, in a history this database no longer has (#80):
 * then the job gets a fresh one, whose submit looks the order up at the
 * supplier before it creates anything.
 */
export async function restartIfFinished(env: Env, jobId: string, now: number): Promise<"alive" | "restarted" | "unknown"> {
  const binding = env.ORDER_WORKFLOW as WorkflowBinding | undefined;
  const rec = await recordFulfilment(env, jobId);
  if (!rec || !binding?.get) return "unknown";
  const inst = await binding.get(rec.instance_id);
  const { status } = await inst.status();
  if (ALIVE.has(status)) {
    await markStarted(env, jobId);
    return "alive";
  }
  if (status === "errored" || status === "terminated") {
    await inst.restart(); // every step is idempotent
    await markStarted(env, jobId);
    return "restarted";
  }
  if (status !== "complete") return "unknown";
  await env.CONSUMER_DB!.prepare(`UPDATE job_fulfilment SET workflow_instance_id = ?, workflow_started_at = NULL, ended_at = NULL, end_reason = NULL, updated_at = ? WHERE job_id = ? AND workflow_instance_id = ?`).bind(`${jobId}-s${now}`, now, jobId, rec.instance_id).run();
  await startOrderWorkflow(env, jobId);
  return "restarted";
}

async function markStarted(env: Env, jobId: string): Promise<void> {
  await env.CONSUMER_DB!.prepare(`UPDATE job_fulfilment SET workflow_started_at = COALESCE(workflow_started_at, ?) WHERE job_id = ?`).bind(Math.floor(Date.now() / 1000), jobId).run();
}
