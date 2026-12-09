// The backup Workflow class (REL-605 #80 part 2). Thin: all logic is in
// src/backup/run.ts so it is unit-tested without the Workflows runtime.
// Retries: each step retries on its own (Workflows default); a config error
// fails the instance at once and the next daily cron starts a new one.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../types";
import { runBackup } from "../backup/run";

export class BackupWorkflow extends WorkflowEntrypoint<Env, Record<string, never>> {
  async run(_event: Readonly<WorkflowEvent<Record<string, never>>>, step: WorkflowStep) {
    const r = await runBackup(this.env, {
      fetch: (...a) => fetch(...a),
      now: () => Date.now(),
      step: {
        do: (name, fn) => step.do(name, fn as () => Promise<never>),
        sleep: (name, seconds) => step.sleep(name, `${seconds} seconds`),
      },
    });
    // Instance output: status and manifest summary only.
    return r.status === "stored" ? { status: r.status, key: r.key, bytes: r.manifest.bytes, sha256: r.manifest.sha256 } : r;
  }
}
