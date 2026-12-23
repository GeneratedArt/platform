// OrderWorkflow (REL-503 #63): the Cloudflare Workflow that drives one
// production job from paid to delivered. Instance id = job id, so a second
// start for the same job is "already exists" (startOrderWorkflow treats it
// as success). Every step is one of the idempotent functions in steps.ts,
// which the inline driver (driver.inline.ts) also runs in CI: a step that
// is retried, or replayed after a restart, changes nothing more. Step
// results carry ids, states and timestamps only.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../types";
import { runOrderWorkflow, type StepRunner } from "./workflow.run";
import { recordErrors } from "./workflow.errors";
import type { WorkflowParams } from "./steps";

export class OrderWorkflow extends WorkflowEntrypoint<Env, WorkflowParams> {
  async run(event: WorkflowEvent<WorkflowParams>, step: WorkflowStep): Promise<string> {
    const steps = step as unknown as StepRunner;
    return recordErrors(this.env, event.payload, steps, () => runOrderWorkflow(this.env, event.payload, steps));
  }
}
