// REL-410 (#61): disputes hold unsubmitted jobs, block refunds, and close
// back to the right state. Events are re-fetched from the fake provider.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver, providerEvent } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay, sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});

const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const ful = (t) => t.db.q("SELECT * FROM job_fulfilment WHERE job_id = ?", t.jobId)[0];
const disputes = (t) => t.db.q("SELECT * FROM disputes WHERE order_id = ?", t.orderId);
const transitionsTo = (t, s) => t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND to_status = ?", t.orderId, s)[0].n;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

async function open(t, opts = {}) {
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor, ...opts });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  return d;
}
async function close(t, d, status) {
  pay.setDispute(d.id, status);
  return quiet(() => deliver(t, "charge.dispute.closed", d.id));
}
async function toShipped(t) {
  const at = ful(t).hold_until + 1;
  await W.tick(t.env, P(t), at);
  sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_d" });
  await W.tick(t.env, P(t), at + 60);
  assert.equal(order(t).status, "shipped");
}

test("dispute before shipment: order disputed, queued job held, created refund cancelled, no submit", async () => {
  const t = await paidOrder({ env: { REFUNDS_ENABLED: "0" } });
  await W.tick(t.env, P(t), Math.floor(Date.now() / 1000));
  assert.equal(order(t).status, "in_hold");
  assert.equal(job(t).state, "queued");
  const rf = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 10, reason: "ops", requestedBy: "ops:test" }));
  assert.equal(rf.state, "created");
  t.env.REFUNDS_ENABLED = "1";
  await open(t);
  const o = order(t);
  assert.equal(o.status, "disputed");
  assert.equal(o.resume_status, "in_hold");
  assert.equal(job(t).state, "held");
  assert.equal(t.db.q("SELECT state FROM refunds WHERE id = ?", rf.id)[0].state, "cancelled");
  // The workflow's claim matches nothing and the driver ends without a supplier call.
  assert.equal(t.db.raw.prepare("UPDATE production_jobs SET state = 'submitting' WHERE id = ? AND state = 'queued'").run(t.jobId).changes, 0);
  assert.deepEqual(await W.tick(t.env, P(t), ful(t).hold_until + 1), { ended: "job_held" });
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 0);
  const g = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null });
  assert.equal(g.json.order.under_review, true);
  for (const leak of ["product_not_received", disputes(t)[0].id]) assert.ok(!g.text.includes(leak), leak);
  // Won while the job was never sent: needs_attention, job still held.
  await close(t, { id: disputes(t)[0].id }, "won");
  assert.equal(order(t).status, "needs_attention");
  assert.equal(order(t).dispute_outcome, "won");
  assert.equal(job(t).state, "held");
});

test("dispute after shipment: resume_status follows delivery; closed won returns to delivered", async () => {
  const t = await paidOrder();
  await toShipped(t);
  const d = await open(t);
  assert.equal(order(t).status, "disputed");
  assert.equal(order(t).resume_status, "shipped");
  sup.advance(job(t).supplier_order_id, "delivered");
  await W.steps.stepRefresh(t.env, P(t));
  assert.equal(order(t).status, "disputed");
  assert.equal(order(t).resume_status, "delivered");
  await close(t, d, "won");
  assert.equal(order(t).status, "delivered");
  assert.equal(order(t).dispute_outcome, "won");
  assert.equal(disputes(t)[0].outcome, "won");
  assert.ok(disputes(t)[0].closed_at);
  const g = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null });
  assert.equal(g.json.order.under_review, false);
});

test("dispute after shipment, closed lost: stays disputed with outcome lost, no refund row", async () => {
  const t = await paidOrder();
  await toShipped(t);
  const d = await open(t);
  await close(t, d, "lost");
  assert.equal(order(t).status, "disputed");
  assert.equal(order(t).dispute_outcome, "lost");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId)[0].n, 0);
  assert.equal(pay.count("createRefund"), 0);
  // Closed stays closed: a late "updated" event changes nothing.
  pay.setDispute(d.id, "under_review");
  await quiet(() => deliver(t, "charge.dispute.updated", d.id));
  assert.equal(disputes(t)[0].outcome, "lost");
  assert.equal(order(t).status, "disputed");
});

test("lost before shipment: held job cancelled", async () => {
  const t = await paidOrder();
  await W.tick(t.env, P(t), Math.floor(Date.now() / 1000));
  const d = await open(t);
  await close(t, d, "lost");
  assert.equal(job(t).state, "cancelled");
  assert.equal(order(t).dispute_outcome, "lost");
});

test("while a dispute is open every refund path is refused before any provider call", async () => {
  const t = await paidOrder();
  await open(t);
  for (const reason of ["unfulfillable", "cancelled", "supplier_failure", "attention_timeout", "ops"]) {
    await assert.rejects(W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 10, reason, requestedBy: "x" }), (e) => e instanceof W.RefundError && e.code === "dispute_open", reason);
  }
  assert.throws(
    () => t.db.raw.prepare("INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at) VALUES ('rf_d', ?, ?, 100000, 1, 'EUR', 'ops', 'created', 'refund:rf_d', 'ops', 1, 1)").run(t.orderId, order(t).payment_intent_id),
    /dispute_open/,
  );
  assert.equal(pay.count("createRefund"), 0);
});

test("duplicate and concurrent dispute events: one row, one transition", async () => {
  const t = await paidOrder();
  const d = pay.dispute(order(t).payment_intent_id);
  const evt = providerEvent("charge.dispute.created", d.id);
  await quiet(async () => {
    await deliver(t, evt);
    await deliver(t, evt);
    await deliver(t, "charge.dispute.funds_withdrawn", d.id);
    await Promise.all([W.applyDisputeEvent(t.env, d), W.applyDisputeEvent(t.env, d), W.applyDisputeEvent(t.env, d)]);
  });
  assert.equal(disputes(t).length, 1);
  assert.equal(transitionsTo(t, "disputed"), 1);
});

test("a dispute first seen closed (closed event before created) records the row without a status change", async () => {
  const t = await paidOrder();
  const d = pay.dispute(order(t).payment_intent_id, { status: "won" });
  const created = providerEvent("charge.dispute.created", d.id);
  await quiet(async () => {
    await deliver(t, "charge.dispute.closed", d.id);
    await deliver(t, created);
  });
  assert.equal(order(t).status, "paid");
  assert.equal(transitionsTo(t, "disputed"), 0);
  assert.equal(disputes(t)[0].outcome, "won");
  const lost = pay.dispute(order(t).payment_intent_id, { status: "lost" });
  await quiet(() => deliver(t, "charge.dispute.created", lost.id));
  assert.equal(order(t).dispute_outcome, "lost");
  assert.equal(order(t).status, "paid");
});

test("the disputes table and logs hold ids and codes only", async () => {
  let t;
  const { lines } = await captureLogs(async () => {
    t = await paidOrder();
    const d = pay.dispute(order(t).payment_intent_id);
    await deliver(t, "charge.dispute.created", d.id);
  });
  const row = disputes(t)[0];
  assert.deepEqual(Object.keys(row).sort(), ["amount_minor", "closed_at", "currency", "due_by", "id", "opened_at", "order_id", "outcome", "payment_intent_id", "reason_code", "status", "updated_at"]);
  const ship = JSON.parse(t.snap.ship_to_json);
  const all = lines.join("\n") + JSON.stringify(row);
  for (const leak of [t.email, ship.line1, ship.name]) assert.ok(!all.includes(leak), leak);
  assert.ok(lines.some((l) => l.includes("alert_dispute_opened")));
});
