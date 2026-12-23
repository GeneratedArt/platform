// The body of OrderWorkflow.run, over a minimal step interface so node
// tests can drive it with a fake step runner and a fake clock. The real
// WorkflowStep satisfies StepRunner.

import type { Env } from "../types";
import { orderMailer } from "./mailer";
import type { SendMail } from "./notify";
import { siteOrigin } from "./links";
import { SUPPLIER_UPDATE } from "./wake";
import {
  stepLoad,
  stepRecheck,
  stepMasterCopy,
  stepCostCheck,
  stepSubmit,
  stepRefresh,
  stepNotifyShipped,
  stepFinish,
  pollSeconds,
  type WorkflowParams,
} from "./steps";
import { codeOnlyErrors } from "./step.errors";

type Serializable = string | number | boolean | null | { [k: string]: Serializable } | Serializable[];
export interface StepConfig {
  retries?: { limit: number; delay: string | number; backoff?: "constant" | "linear" | "exponential" };
  timeout?: string | number;
}
export interface StepRunner {
  do<T extends Serializable>(name: string, fn: () => Promise<T>): Promise<T>;
  do<T extends Serializable>(name: string, config: StepConfig, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: string | number): Promise<void>;
  sleepUntil(name: string, timestamp: Date | number): Promise<void>;
  waitForEvent(name: string, options: { type: string; timeout?: number }): Promise<unknown>;
}

// Bounded: 6-hourly polls for up to 60 days, then the run ends and the
// sweeper (#64) and daily reconciliation (#79) take over.
export const MAX_POLLS = 240;
const SUPPLIER_RETRY: StepConfig = { retries: { limit: 5, delay: "1 minute", backoff: "exponential" }, timeout: "2 minutes" };
// One retry: the cost check must not hold up a print.
const COST_CHECK: StepConfig = { retries: { limit: 1, delay: "10 seconds" }, timeout: "1 minute" };
const DB_RETRY: StepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

const ended = (r: object): r is { end: true; reason: string } => "end" in r;

export async function runOrderWorkflow(env: Env, p: WorkflowParams, engine: StepRunner): Promise<string> {
  const step = codeOnlyErrors(engine);
  const finish = async (reason: string) => {
    await step.do("finish", DB_RETRY, async () => {
      await stepFinish(env, p, reason);
      return reason;
    });
    return reason;
  };

  const loaded = await step.do("load", DB_RETRY, () => stepLoad(env, p) as Promise<Serializable>) as { hold_until: number } | { end: true; reason: string };
  if (ended(loaded)) return finish(loaded.reason);
  try {
    await step.sleepUntil("hold", new Date(loaded.hold_until * 1000));
  } catch (e) {
    // sleepUntil throws when its time has passed: a reprint, a resubmitted
    // job, or a run that was started late or restarted has no hold left. Any
    // other failure must not cut a hold short, so read the clock.
    const over = await step.do("hold-over", DB_RETRY, async () => Date.now() >= loaded.hold_until * 1000);
    if (!over) throw e;
  }

  const job = await step.do("job-state", DB_RETRY, async () => {
    const j = await env.CONSUMER_DB!.prepare(`SELECT state, supplier_order_id FROM production_jobs WHERE id = ?`).bind(p.job_id).first<{ state: string; supplier_order_id: string | null }>();
    return { state: j?.state ?? "missing", sent: !!j?.supplier_order_id };
  });
  if ((job.state === "held" || job.state === "cancelled") && !job.sent) return finish(`job_${job.state}`);
  // cancel_requested: a cancel (#66) that is not settled yet; the recheck ends the run.
  if (job.state === "queued" || job.state === "submitting" || job.state === "cancel_requested") {
    const rc = (await step.do("recheck", DB_RETRY, () => stepRecheck(env, p) as Promise<Serializable>)) as object;
    if (ended(rc)) return finish(rc.reason);
    const mc = (await step.do("master-copy", DB_RETRY, () => stepMasterCopy(env, p) as Promise<Serializable>)) as object;
    if (ended(mc)) return finish(mc.reason);
    try {
      await step.do("cost-check", COST_CHECK, () => stepCostCheck(env, p) as Promise<Serializable>);
    } catch {
      // Timed out twice: submit anyway.
    }
    const sb = (await step.do("submit", SUPPLIER_RETRY, () => stepSubmit(env, p) as Promise<Serializable>)) as object;
    if (ended(sb)) return finish(sb.reason);
  }

  const send = (orderMailer() as SendMail | null) ?? null;
  const statusUrl = (id: string) => `${siteOrigin(env)}/orders/view/?o=${id}`;
  for (let i = 0; i < MAX_POLLS; i++) {
    const rf = (await step.do(`refresh-${i}`, SUPPLIER_RETRY, () => stepRefresh(env, p) as Promise<Serializable>)) as { stage: string; delivered: boolean } | { end: true; reason: string };
    if (ended(rf)) return finish(rf.reason);
    await step.do(`notify-shipped-${i}`, DB_RETRY, () => stepNotifyShipped(env, p, send, statusUrl));
    if (rf.delivered) return finish("delivered");
    // A supplier callback wakes the run (wake.ts); the timeout, which throws,
    // is the polling fallback. Either way the next refresh re-reads the state.
    try {
      await step.waitForEvent(`poll-${i}`, { type: SUPPLIER_UPDATE, timeout: pollSeconds(env) * 1000 });
    } catch (e) {
      // Timed out: poll. Any other failure returns at once, so sleep instead
      // of spending every poll in a moment.
      if (!/time(d )?-?out/i.test((e as Error)?.message ?? "")) await step.sleep(`poll-${i}`, `${pollSeconds(env)} seconds`);
    }
  }
  return finish("poll_limit");
}
