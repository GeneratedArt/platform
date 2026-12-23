// After a paid claim commits (REL-404 #60, REL-503 #63, REL-405 #65): start
// fulfilment for the queued job and send the receipt. Shared by the payment
// webhook and the sweeper (#64), so a claim the sweeper repairs is followed
// exactly as one the webhook made. Never throws: a failed start is reported
// and the sweeper finds the queued job again; the minute drain retries mail.

import type { Env } from "../types";
import { faultPoint } from "../lib/faults";
import { commerceAlert, commerceLog } from "../lib/commerceLog";
import { replayMoneyEvents } from "./moneyEvents";
import { startOrderWorkflow, WorkflowStartError } from "./start";
import { sendReceiptMail } from "./receipt";

export async function startFulfilment(env: Env, db: D1Database, orderId: string): Promise<"started" | "exists" | "no_job" | "failed"> {
  try {
    const j = await db.prepare(`SELECT id FROM production_jobs WHERE order_id = ? AND state = 'queued' ORDER BY seq DESC LIMIT 1`).bind(orderId).first<{ id: string }>();
    if (!j) return "no_job";
    // #64 acceptance: the paid batch committed, the start is lost.
    faultPoint(env, "after_paid_batch_before_workflow_start");
    return await startOrderWorkflow(env, j.id);
  } catch (e) {
    const code = e instanceof WorkflowStartError ? e.code : (e as Error)?.name === "InjectedFault" ? "fault_injected" : "start_failed";
    commerceAlert("workflow_start_failed", { order_id: orderId, code });
    return "failed";
  }
}

export async function startReceipt(env: Env, orderId: string): Promise<void> {
  try {
    await sendReceiptMail(env, orderId);
  } catch {
    commerceLog("receipt_mail_failed", { order_id: orderId, code: "storage" }, "error");
  }
}

export async function afterClaim(env: Env, db: D1Database, orderId: string): Promise<void> {
  // A dispute or refund that arrived before this claim applies now, before
  // anything is sent to print.
  try {
    await replayMoneyEvents(env, { now: Math.floor(Date.now() / 1000), limit: 10, all: true });
  } catch {
    commerceLog("money_event_replay_failed", { order_id: orderId, code: "storage" }, "error"); // the sweeper tries again
  }
  await Promise.all([startFulfilment(env, db, orderId), startReceipt(env, orderId)]);
}
