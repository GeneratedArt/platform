// Alert S5 `workflow_errored` (#81): a failed OrderWorkflow run is recorded in
// job_fulfilment, and the mark goes when a restarted run gets through.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];

// Runs each step once; `onSleep` moves the supplier while the run waits.
function fakeStep({ onSleep = () => {} } = {}) {
  return {
    do: async (name, a, b) => (typeof a === "function" ? a : b)(),
    sleep: async (name) => onSleep(name),
    sleepUntil: async (name) => onSleep(name),
    waitForEvent: async (name) => { await onSleep(name); throw new Error("wait timed out"); },
  };
}

const mark = (t) => t.db.q("SELECT ended_at, end_reason FROM job_fulfilment WHERE job_id = ?", t.jobId)[0];
const recorded = (t, step) => captureLogs(() => W.recordErrors(t.env, P(t), step, () => W.runOrderWorkflow(t.env, P(t), step)));

test("a run that fails is recorded and still fails; a restart that reads the supplier clears the mark, and its own end is kept", async () => {
  const t = await paidOrder();
  const broken = fakeStep();
  const run = broken.do;
  broken.do = (name, a, b) => (name === "submit" ? Promise.reject(new Error("supplier unreachable")) : run(name, a, b));
  await assert.rejects(recorded(t, broken), /supplier unreachable/);
  assert.deepEqual({ ...mark(t) }, { ended_at: null, end_reason: "workflow_errored" });

  let atFirstPoll = null;
  const restart = fakeStep({ onSleep: (n) => {
    if (n !== "poll-0") return;
    atFirstPoll = mark(t).end_reason;
    sup.advance(job(t).supplier_order_id, "delivered");
  } });
  assert.equal((await recorded(t, restart)).result, "delivered");
  assert.equal(atFirstPoll, null, "cleared once the run reads the supplier");
  assert.equal(mark(t).end_reason, "delivered");
  assert.notEqual(mark(t).ended_at, null);
});

test("a restart that ends before the supplier replaces the mark with its own reason; a failed record keeps the first error", async () => {
  const t = await paidOrder();
  t.db.raw.prepare("UPDATE job_fulfilment SET end_reason = 'workflow_errored' WHERE job_id = ?").run(t.jobId);
  const step = fakeStep({ onSleep: (n) => { if (n === "hold") t.db.raw.prepare("UPDATE production_jobs SET state = 'held' WHERE id = ?").run(t.jobId); } });
  assert.equal((await recorded(t, step)).result, "job_held");
  assert.equal(mark(t).end_reason, "job_held");

  const down = fakeStep();
  down.do = async (name) => { throw new Error(name === "record-error" ? "database down" : "first error"); };
  await assert.rejects(recorded(await paidOrder(), down), /first error/);
});

test("the Workflow class records its failures", () => {
  assert.match(readFileSync(new URL("../src/orders/workflow.ts", import.meta.url), "utf8"), /recordErrors\(this\.env, event\.payload, steps, \(\) => runOrderWorkflow\(/);
});
