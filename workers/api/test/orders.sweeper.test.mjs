// REL-407a (#64): the reconciliation sweeper over the fake payment client,
// the mock supplier, a fake Workflow binding and local D1. Synthetic only.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});

const ENV = { ALERT_MOCK: "1" };
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const jobs = (t) => t.db.q("SELECT * FROM production_jobs WHERE order_id = ?", t.orderId);
const ful = (t, jobId) => t.db.q("SELECT * FROM job_fulfilment WHERE job_id = ?", jobId)[0];
const alertKeys = () => W.mockAlerts.map((a) => a.key.split(":")[0]);
const creates = () => sup.count("createOrder");
const sweep = (t, now) => captureLogs(() => W.runSweeper(t.env, now ? { now } : {})).then((r) => r.result);
const nowS = () => Math.floor(Date.now() / 1000);

function fakeWorkflow() {
  const created = [];
  return {
    created,
    async create({ id, params }) {
      if (created.some((c) => c.id === id)) throw new Error("instance already exists");
      created.push({ id, params });
    },
    async get() {
      return { status: async () => ({ status: "running" }), restart: async () => { throw new Error("not expected"); } };
    },
  };
}

test("missed webhook: one run claims the paid session (one order, one job); a second run and the late webhook change nothing", async () => {
  const t = await paidOrder({ deliver: false, env: ENV });
  assert.equal(order(t).status, "awaiting_payment");
  t.db.raw.prepare("UPDATE checkout_attempts SET created_at = created_at - 600 WHERE order_id = ?").run(t.orderId);
  const r1 = await sweep(t);
  assert.equal(r1.unclaimed.repaired, 1);
  assert.equal(order(t).status, "paid");
  assert.equal(jobs(t).length, 1);
  assert.ok(alertKeys().includes("sweeper_repaired_claim"));
  const r2 = await sweep(t);
  assert.equal(r2.unclaimed.checked, 0);
  await captureLogs(() => t.deliverWebhook());
  assert.equal(order(t).status, "paid");
  assert.equal(jobs(t).length, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM checkout_attempts WHERE order_id = ? AND status = 'complete'", t.orderId)[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM sweeper_runs WHERE error_code IS NULL AND finished_at IS NOT NULL")[0].n, 2);
});

test("missed webhook with a mismatched amount ends paid_unfulfillable with exactly one refund row", async () => {
  const t = await paidOrder({ deliver: false, env: ENV, complete: { amount: 999 } });
  t.db.raw.prepare("UPDATE checkout_attempts SET created_at = created_at - 600 WHERE order_id = ?").run(t.orderId);
  await sweep(t);
  await sweep(t);
  assert.equal(order(t).status, "refund_pending");
  assert.equal(jobs(t).length, 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.equal(pay.count("createRefund"), 1);
  assert.ok(t.db.q("SELECT 1 FROM order_events WHERE order_id = ? AND to_status = 'paid_unfulfillable'", t.orderId).length);
});

test("an open session is left alone; one the provider reports expired closes its attempt (no local timer)", async () => {
  const t = await paidOrder({ deliver: false, env: ENV, complete: { paymentStatus: "unpaid" } });
  t.db.raw.prepare("UPDATE checkout_attempts SET created_at = created_at - 600 WHERE order_id = ?").run(t.orderId);
  pay.sessions.get(t.sid).status = "open";
  await sweep(t);
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", t.orderId)[0].status, "open");
  pay.lapse(t.sid);
  const r = await sweep(t);
  assert.equal(r.unclaimed.repaired, 1);
  assert.equal(t.db.q("SELECT SUM(unclaimed_repaired) n FROM sweeper_runs")[0].n, 0, "an abandoned checkout is not a missed webhook (alert W3)");
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", t.orderId)[0].status, "expired");
  assert.equal(order(t).status, "awaiting_payment");
});

test("fault after_paid_batch_before_workflow_start: the sweeper starts the instance once the hold and threshold pass; a second run does not start another", async () => {
  const wf = fakeWorkflow();
  const t = await paidOrder({ env: { ...ENV, ORDER_WORKFLOW: wf, FAULT_INJECT: "after_paid_batch_before_workflow_start" } });
  delete t.env.FAULT_INJECT;
  const [j] = jobs(t);
  assert.equal(order(t).status, "paid");
  assert.equal(j.state, "queued");
  assert.equal(wf.created.length, 0);
  assert.equal(ful(t, j.id), undefined, "the start was lost before it recorded anything");
  const hold = order(t).paid_at + 45 * 60;
  const early = await sweep(t, hold + 10);
  assert.equal(early.unstarted.checked, 0, "inside the threshold nothing is started");
  await sweep(t, hold + 601);
  assert.deepEqual(wf.created.map((c) => c.id), [j.id]);
  await sweep(t, hold + 1300);
  assert.equal(wf.created.length, 1);
});

test("without a Workflow binding an unstarted job raises job_not_started; a paid order with no job pages paid_without_job", async () => {
  const t = await paidOrder({ env: ENV });
  const [j] = jobs(t);
  const hold = ful(t, j.id).hold_until;
  await sweep(t, hold + 601);
  assert.ok(alertKeys().includes("job_not_started"));
  t.db.raw.prepare("DELETE FROM job_fulfilment WHERE job_id = ?").run(j.id);
  t.db.raw.prepare("DELETE FROM supplier_jobs WHERE job_id = ?").run(j.id);
  t.db.raw.prepare("DELETE FROM production_jobs WHERE id = ?").run(j.id);
  W.mockAlerts.length = 0;
  await sweep(t, hold + 1300);
  const a = W.mockAlerts.find((x) => x.key.startsWith("paid_without_job"));
  assert.equal(a?.severity, "page");
  assert.equal(order(t).status, "paid", "no automatic action");
});

async function stuckSubmitting(fault) {
  const t = await paidOrder({ env: ENV });
  const [j] = jobs(t);
  const at = ful(t, j.id).hold_until + 1;
  t.env.FAULT_INJECT = fault;
  await assert.rejects(W.tick(t.env, { order_id: t.orderId, job_id: j.id }, at));
  delete t.env.FAULT_INJECT;
  assert.equal(jobs(t)[0].state, "submitting");
  return { t, j, at };
}

test("stuck submitting with the supplier order already made: persisted as submitted with zero new creates", async () => {
  const { t, at } = await stuckSubmitting("after_supplier_create_before_persist");
  assert.equal(creates(), 1);
  const r = await sweep(t, at + 601);
  assert.equal(r.submitting.repaired, 1);
  assert.equal(jobs(t)[0].state, "submitted");
  assert.equal(order(t).status, "in_production");
  assert.equal(creates(), 1);
});

test("stuck submitting with no supplier order: exactly one create", async () => {
  const { t, at } = await stuckSubmitting("supplier_create_timeout");
  assert.equal(creates(), 0);
  await sweep(t, at + 601);
  await sweep(t, at + 1300);
  assert.equal(jobs(t)[0].state, "submitted");
  assert.equal(creates(), 1);
});

test("two supplier orders for one reference: page supplier_duplicate_order, no cancel, no refund, job untouched", async () => {
  const { t, at } = await stuckSubmitting("after_supplier_create_before_persist");
  const first = [...sup.orders.values()][0];
  await sup.createOrder(first.payload, { idempotencyKey: first.reference });
  const r = await sweep(t, at + 601);
  assert.ok(r.submitting.alerts >= 1);
  const a = W.mockAlerts.find((x) => x.key.startsWith("supplier_duplicate_order"));
  assert.equal(a.severity, "page");
  assert.equal(jobs(t)[0].state, "submitting");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds")[0].n, 0);
  assert.equal(sup.calls.filter((c) => c.op === "cancelOrder").length, 0);
});

test("a refund left `created` for two hours is re-issued under the same key: one provider refund", async () => {
  const t = await paidOrder({ env: { ...ENV, REFUNDS_ENABLED: "0" } });
  const row = (await captureLogs(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }))).result;
  assert.equal(row.state, "created");
  t.env.REFUNDS_ENABLED = "1";
  t.db.raw.prepare("UPDATE refunds SET created_at = created_at - 7200 WHERE id = ?").run(row.id);
  const r1 = await sweep(t);
  assert.equal(r1.refunds.repaired, 1);
  await sweep(t);
  assert.equal(pay.count("createRefund"), 1);
  const [ref] = [...pay.refunds.values()];
  assert.equal(ref.metadata.refund_id, row.id);
  assert.equal(t.db.q("SELECT state FROM refunds WHERE id = ?", row.id)[0].state, "pending");
});

test("a pending refund the provider reports failed becomes refund_failed and raises an alert", async () => {
  const t = await paidOrder({ env: ENV });
  const row = (await captureLogs(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "ops", requestedBy: "ops:test" }))).result;
  const pending = t.db.q("SELECT * FROM refunds WHERE id = ?", row.id)[0];
  assert.equal(pending.state, "pending");
  pay.setRefund(pending.provider_refund_id, "failed", "expired_or_canceled_card");
  t.db.raw.prepare("UPDATE refunds SET created_at = created_at - 7200 WHERE id = ?").run(row.id);
  await sweep(t);
  assert.equal(t.db.q("SELECT state FROM refunds WHERE id = ?", row.id)[0].state, "failed");
  assert.ok(alertKeys().includes("refund_failed"));
});

test("a refund pending past REFUND_STUCK_ALERT_H alerts refund_stuck once a day per row", async () => {
  const t = await paidOrder({ env: ENV });
  const row = (await captureLogs(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }))).result;
  t.db.raw.prepare("UPDATE refunds SET created_at = created_at - ? WHERE id = ?").run(241 * 3600, row.id);
  await sweep(t);
  await sweep(t);
  assert.equal(W.mockAlerts.filter((a) => a.key === `refund_stuck:${row.id}`).length, 1);
});

test("a check that throws is recorded, pages sweeper_failed, and the other checks still run", async () => {
  const t = await paidOrder({ deliver: false, env: ENV });
  t.db.raw.prepare("UPDATE checkout_attempts SET created_at = created_at - 600 WHERE order_id = ?").run(t.orderId);
  pay.script = { retrieveSession: () => { throw new Error("boom"); } };
  const r = await sweep(t);
  assert.match(r.unclaimed.error_code, /^unclaimed:/);
  assert.ok(r.refunds && r.refunds.error_code === undefined);
  assert.ok(alertKeys().includes("sweeper_failed"));
  const run = t.db.q("SELECT * FROM sweeper_runs WHERE id = ?", r.run_id)[0];
  assert.match(run.error_code, /^unclaimed:/);
  assert.ok(run.finished_at);
});

test("runs are pruned after 14 days; SWEEP_ENABLED=0 skips", async () => {
  const t = await paidOrder({ env: ENV });
  await sweep(t, nowS() - 15 * 86400);
  await sweep(t);
  assert.equal(await W.pruneSweeperRuns(t.env.CONSUMER_DB), 1);
  t.env.SWEEP_ENABLED = "0";
  assert.equal(await W.runSweeper(t.env), "skipped");
});

test("scheduled dispatch: */5 runs only the sweeper, 0 4 runs the daily jobs, an unknown string runs nothing", () => {
  assert.deepEqual(Object.keys(W.JOBS["*/5 * * * *"]), ["sweeper", "cancel_settle", "failed_jobs", "attention_expiry", "ledger_resume", "ledger_stale"]);
  assert.ok(!("frozen_audit" in W.JOBS["*/5 * * * *"]));
  assert.ok("frozen_audit" in W.JOBS["0 4 * * *"] && "sweeper_prune" in W.JOBS["0 4 * * *"]);
  return W.runScheduled("7 7 7 7 7", {}, { waitUntil() {} }).then((r) => assert.deepEqual(r, []));
});
