// In-process driver for the order workflow steps (REL-503 #63): CI and
// tests, and staging before the Workflow binding exists. `tick(now)`
// advances one job as far as it can at that moment and reports where it
// waits. It runs the same idempotent steps the Workflow class will.

import type { Env } from "../types";
import { stepLoad, stepRecheck, stepMasterCopy, stepCostCheck, stepSubmit, stepRefresh, stepNotifyShipped, stepFinish, type WorkflowParams } from "./steps";
import type { SendMail } from "./notify";
import { orderMailer } from "./mailer";

export type TickResult =
  | { waiting: "hold"; until: number }
  | { waiting: "supplier"; stage: string }
  | { ended: string };

export async function tick(env: Env, p: WorkflowParams, now: number, opts: { sendMail?: SendMail | null; statusUrl?: (id: string) => string } = {}): Promise<TickResult> {
  const statusUrl = opts.statusUrl ?? ((id) => `${env.SITE_ORIGIN ?? ""}/orders/view/?o=${id}`);
  const ended = await env.CONSUMER_DB!.prepare(`SELECT end_reason FROM job_fulfilment WHERE job_id = ? AND ended_at IS NOT NULL`).bind(p.job_id).first<{ end_reason: string }>();
  if (ended) return { ended: ended.end_reason };
  const loaded = await stepLoad(env, p);
  if ("end" in loaded) return finish(env, p, loaded.reason);
  if (now < loaded.hold_until) return { waiting: "hold", until: loaded.hold_until };
  const j = await env.CONSUMER_DB!.prepare(`SELECT state, supplier_order_id FROM production_jobs WHERE id = ?`).bind(p.job_id).first<{ state: string; supplier_order_id: string | null }>();
  // Held (dispute, asset or address problem) or cancelled before reaching
  // the supplier: nothing to poll. An operator release (#67) starts a new run.
  if ((j?.state === "held" || j?.state === "cancelled") && !j.supplier_order_id) return finish(env, p, `job_${j.state}`);
  // cancel_requested: a cancel (#66) that is not settled yet; the recheck ends the run.
  if (j?.state === "queued" || j?.state === "submitting" || j?.state === "cancel_requested") {
    const rc = await stepRecheck(env, p);
    if ("end" in rc) return finish(env, p, rc.reason);
    const mc = await stepMasterCopy(env, p);
    if ("end" in mc) return finish(env, p, mc.reason);
    await stepCostCheck(env, p);
    const sb = await stepSubmit(env, p, now);
    if ("end" in sb) return finish(env, p, sb.reason);
  }
  const rf = await stepRefresh(env, p, now);
  if ("end" in rf) return finish(env, p, rf.reason);
  await stepNotifyShipped(env, p, opts.sendMail !== undefined ? opts.sendMail : ((orderMailer() as SendMail | null) ?? null), statusUrl);
  if (rf.delivered) return finish(env, p, "delivered");
  return { waiting: "supplier", stage: rf.stage };
}

async function finish(env: Env, p: WorkflowParams, reason: string): Promise<TickResult> {
  await stepFinish(env, p, reason);
  return { ended: reason };
}
