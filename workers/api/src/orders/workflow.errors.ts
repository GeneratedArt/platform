// A failed OrderWorkflow run leaves a mark in job_fulfilment, so the alert
// rule S5 `workflow_errored` (#81) and an operator can see it: end_reason =
// 'workflow_errored' with ended_at still NULL (the job is not finished, and a
// restart may still finish it). The mark goes when a restarted run reads the
// supplier (stepRefresh), when a run ends (stepFinish), or when the job is
// resubmitted. An instance the platform stops without running this code, for
// example one terminated by hand, leaves no mark.

import type { Env } from "../types";
import { errorCode } from "../lib/log";
import { commerceLog } from "../lib/commerceLog";
import type { WorkflowParams } from "./steps";
import type { StepConfig, StepRunner } from "./workflow.run";

export const WORKFLOW_ERRORED = "workflow_errored";
const RETRY: StepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

export async function markWorkflowErrored(env: Env, p: WorkflowParams): Promise<void> {
  await env.CONSUMER_DB!
    .prepare(`UPDATE job_fulfilment SET end_reason = ?, updated_at = ? WHERE job_id = ? AND ended_at IS NULL`)
    .bind(WORKFLOW_ERRORED, Math.floor(Date.now() / 1000), p.job_id)
    .run();
}

export async function clearWorkflowErrored(env: Env, p: WorkflowParams): Promise<void> {
  await env.CONSUMER_DB!
    .prepare(`UPDATE job_fulfilment SET end_reason = NULL WHERE job_id = ? AND ended_at IS NULL AND end_reason = ?`)
    .bind(p.job_id, WORKFLOW_ERRORED)
    .run();
}

/** Runs the workflow body; a failure is recorded, then thrown on, so the instance still ends as errored. */
export async function recordErrors(env: Env, p: WorkflowParams, step: StepRunner, run: () => Promise<string>): Promise<string> {
  try {
    return await run();
  } catch (e) {
    try {
      await step.do("record-error", RETRY, async () => {
        await markWorkflowErrored(env, p);
        commerceLog("workflow_errored", { order_id: p.order_id, job_id: p.job_id, code: errorCode(e) }, "error");
        return true;
      });
    } catch {
      commerceLog("workflow_error_unrecorded", { job_id: p.job_id }, "error");
    }
    throw e;
  }
}
