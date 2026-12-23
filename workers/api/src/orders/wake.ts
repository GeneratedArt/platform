// Wakes the Workflow run of a job after a supplier callback (REL-503 #63).
// The event carries the job id only: the run re-reads the supplier's state
// itself. Never throws: without a wake the run polls at its next timeout.

import type { Env } from "../types";
import { commerceLog } from "../lib/commerceLog";
import type { WorkflowBinding } from "./start";

export const SUPPLIER_UPDATE = "supplier-update";

export async function wakeOrderWorkflow(env: Env, jobId: string): Promise<"sent" | "no_run" | "failed"> {
  try {
    const binding = env.ORDER_WORKFLOW as WorkflowBinding | undefined;
    if (!binding?.get) return "no_run";
    const f = await env.CONSUMER_DB!
      .prepare(`SELECT workflow_instance_id AS id FROM job_fulfilment WHERE job_id = ? AND workflow_started_at IS NOT NULL AND ended_at IS NULL`)
      .bind(jobId)
      .first<{ id: string }>();
    if (!f) return "no_run";
    const run = await binding.get(f.id);
    await run.sendEvent({ type: SUPPLIER_UPDATE, payload: { job_id: jobId } });
    return "sent";
  } catch {
    commerceLog("workflow_wake_failed", { job_id: jobId });
    return "failed";
  }
}
