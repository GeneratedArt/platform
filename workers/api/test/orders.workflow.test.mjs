// REL-503 (#63): one synthetic print from paid to delivered through the
// idempotent workflow steps, driven inline with a fake clock, the mock
// supplier and the R2 shim. No network, no real provider.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";
import { sha256hex } from "./fixtures/commerce/r2.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const ful = (t) => t.db.q("SELECT * FROM job_fulfilment WHERE job_id = ?", t.jobId)[0];
const events = (t) => t.db.q("SELECT seq, from_status, to_status, actor_kind FROM order_events WHERE order_id = ? ORDER BY seq", t.orderId);
const creates = () => sup.calls.filter((c) => c.op === "createOrder").length;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });

function mailer() {
  const sent = [];
  const fn = async (m) => (sent.push(m), { ok: true });
  fn.sent = sent;
  return fn;
}

test("one synthetic print: paid -> in_hold -> submitting -> in_production -> shipped -> delivered", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  // The webhook recorded fulfilment; without the binding the start fails closed and is logged.
  const f0 = ful(t);
  assert.ok(f0, "job_fulfilment recorded by the webhook");
  assert.equal(f0.workflow_started_at, null);
  assert.equal(f0.hold_until, order(t).paid_at + 45 * 60);

  const now = Math.floor(Date.now() / 1000);
  const mail = mailer();
  const r1 = await W.tick(t.env, P(t), now, { sendMail: mail });
  assert.deepEqual(r1, { waiting: "hold", until: f0.hold_until });
  assert.equal(order(t).status, "in_hold");
  assert.equal(creates(), 0, "no supplier call during the hold");

  const after = f0.hold_until + 1;
  const r2 = await W.tick(t.env, P(t), after, { sendMail: mail });
  assert.deepEqual(r2, { waiting: "supplier", stage: "accepted" });
  assert.equal(order(t).status, "in_production");
  assert.equal(job(t).state, "submitted");
  assert.equal(creates(), 1);
  // Ordered master copied once, hash checked.
  const copied = await t.bucket.get(t.snap.ordered_master_key);
  assert.ok(copied);
  assert.equal(sha256hex(new Uint8Array(await copied.arrayBuffer())), t.snap.master_sha256);
  assert.ok(ful(t).master_copied_at);

  const soid = job(t).supplier_order_id;
  sup.advance(soid, "in_production");
  assert.deepEqual(await W.tick(t.env, P(t), after + 3600, { sendMail: mail }), { waiting: "supplier", stage: "in_production" });

  sup.advance(soid, "shipped", { id: "shp_1" });
  assert.deepEqual(await W.tick(t.env, P(t), after + 7200, { sendMail: mail }), { waiting: "supplier", stage: "shipped" });
  assert.equal(order(t).status, "shipped");
  assert.equal(mail.sent.length, 1);
  const m = mail.sent[0];
  assert.equal(m.template, "order_shipped");
  assert.equal(m.idempotencyKey, `shipped:${t.orderId}:shp_1`);
  assert.equal(m.to, t.email);
  assert.equal(m.params.carrier, "SynthPost");
  assert.ok(ful(t).estimated_delivery_at);
  // A second tick does not mail again.
  await W.tick(t.env, P(t), after + 7300, { sendMail: mail });
  assert.equal(mail.sent.length, 1);

  sup.advance(soid, "delivered");
  assert.deepEqual(await W.tick(t.env, P(t), after + 86400, { sendMail: mail }), { ended: "delivered" });
  assert.equal(order(t).status, "delivered");
  assert.equal(ful(t).delivered_basis, "supplier");
  assert.equal(ful(t).end_reason, "delivered");

  const path = events(t).filter((e) => e.to_status && e.from_status !== e.to_status).map((e) => e.to_status);
  for (const s of ["in_hold", "submitting", "in_production", "shipped", "delivered"]) assert.ok(path.includes(s), s);
  assert.deepEqual(path.slice(path.indexOf("in_hold")), ["in_hold", "submitting", "in_production", "shipped", "delivered"]);
  const seqs = events(t).map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(order(t).version, seqs.at(-1));

  // Ended: further ticks change nothing and never call the supplier.
  const before = sup.calls.length;
  assert.deepEqual(await W.tick(t.env, P(t), after + 99999), { ended: "delivered" });
  assert.equal(sup.calls.length, before);
});

test("steps are idempotent: load, master copy and submit twice give one order and one copy", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  await W.steps.stepLoad(t.env, P(t));
  await W.steps.stepLoad(t.env, P(t));
  assert.equal(events(t).filter((e) => e.to_status === "in_hold").length, 1);
  const a = await W.steps.stepMasterCopy(t.env, P(t));
  const b = await W.steps.stepMasterCopy(t.env, P(t));
  assert.deepEqual(a, b);
  await W.steps.stepSubmit(t.env, P(t));
  await W.steps.stepSubmit(t.env, P(t));
  assert.equal(creates(), 1);
  assert.equal(order(t).status, "in_production");
});

test("a dispute during the hold ends the run with no supplier call", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  const now = Math.floor(Date.now() / 1000);
  await W.tick(t.env, P(t), now);
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "disputed", { kind: "payment_webhook" }), "moved");
  const r = await W.tick(t.env, P(t), ful(t).hold_until + 1);
  assert.deepEqual(r, { ended: "order_disputed" });
  assert.equal(creates(), 0);
  assert.equal(sup.calls.filter((c) => c.op === "findOrdersByReference").length, 0);
});

test("master hash mismatch: order needs_attention, job held, no supplier call", async () => {
  const t = await paidOrder({ masterInBucket: false });
  await t.bucket.put(t.snap.master_key, new TextEncoder().encode("different bytes"), { httpMetadata: { contentType: "image/png" } });
  let r;
  const logs = await captureLogs(async () => { r = await W.tick(t.env, P(t), ful(t).hold_until + 1); });
  assert.deepEqual(r, { ended: "master_unavailable" });
  assert.equal(order(t).status, "needs_attention");
  assert.equal(job(t).state, "held");
  assert.equal(job(t).last_error_code, "master_hash_mismatch");
  assert.equal(creates(), 0);
  assert.equal(await t.bucket.head(t.snap.ordered_master_key), null);
  assert.ok(logs.lines.some((l) => l.includes("alert_master_unavailable")));
});

test("delivered by estimate: shipped with no delivery scan after estimate + grace", async () => {
  const t = await paidOrder();
  const at = ful(t).hold_until + 1;
  await W.tick(t.env, P(t), at);
  sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_e" });
  await W.tick(t.env, P(t), at + 60);
  const est = ful(t).estimated_delivery_at;
  assert.ok(est > at);
  assert.deepEqual(await W.tick(t.env, P(t), est + 2 * 86400), { waiting: "supplier", stage: "shipped" });
  assert.deepEqual(await W.tick(t.env, P(t), est + 3 * 86400 + 1), { ended: "delivered" });
  assert.equal(order(t).status, "delivered");
  assert.equal(ful(t).delivered_basis, "estimate");
});

test("supplier cancellation cancels the order and ends the run", async () => {
  const t = await paidOrder();
  await W.tick(t.env, P(t), ful(t).hold_until + 1);
  sup.flag(job(t).supplier_order_id, { cancelled: true });
  const r = await W.tick(t.env, P(t), ful(t).hold_until + 100);
  assert.deepEqual(r, { ended: "supplier_cancelled" });
});

test("advanceOrderStatus is forward only and leaves frozen orders alone", async () => {
  const t = await paidOrder();
  await W.tick(t.env, P(t), ful(t).hold_until + 1);
  assert.equal(order(t).status, "in_production");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "in_hold", { kind: "workflow" }), "noop");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "in_production", { kind: "supplier" }), "noop");
  assert.equal(order(t).status, "in_production");
  // While disputed, a forward observation moves resume_status only.
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "disputed", { kind: "payment_webhook" }), "moved");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "shipped", { kind: "supplier" }), "resume_advanced");
  assert.equal(order(t).status, "disputed");
  assert.equal(order(t).resume_status, "shipped");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "in_production", { kind: "supplier" }), "noop");
});

test("startOrderWorkflow: one instance per job, fails closed without a binding or when switched off", async () => {
  const t = await paidOrder();
  const created = [];
  const binding = { create: async (o) => { if (created.some((c) => c.id === o.id)) throw new Error("instance already exists"); created.push(o); } };
  assert.equal(await W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: binding }, t.jobId), "started");
  assert.deepEqual(created, [{ id: t.jobId, params: { order_id: t.orderId, job_id: t.jobId } }]);
  assert.ok(ful(t).workflow_started_at);
  assert.equal(await W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: binding }, t.jobId), "exists");
  assert.equal(created.length, 1);
  await assert.rejects(W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: undefined }, t.jobId), { message: "workflow_unconfigured" });
  await assert.rejects(W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: binding, ORDER_WORKFLOW_ENABLED: "0" }, t.jobId), { message: "workflow_disabled" });
  await assert.rejects(W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: binding }, "job_missing"), { message: "job_not_found" });
});

test("webhook start failure is logged as an alert and never fails the webhook", async () => {
  let t;
  const logs = await captureLogs(async () => { t = await paidOrder(); });
  assert.ok(logs.lines.some((l) => l.includes("alert_workflow_start_failed") && l.includes("workflow_unconfigured")));
  assert.ok(ful(t));
});

test("shipped mail carries order number, carrier, tracking and status link only", () => {
  const r = W.renderOrderShipped({ order_number: "GA-0001", carrier: "SynthPost", tracking_url: "https://track.example.test/x", status_url: "https://generatedart.com/orders/view/?o=o1" });
  assert.match(r.subject, /GA-0001/);
  for (const w of ["artwork", "style", "kept", "signal", "piece"]) assert.ok(!r.text.toLowerCase().includes(w), w);
});

test("MASTER_BYTES fixture hash matches the snapshot", async () => {
  const t = await paidOrder();
  assert.equal(t.snap.master_sha256, sha256hex(MASTER_BYTES));
});

test("lease clock seam (#62/#69): after a create timeout, tick's clock ages the 120 s lease; one supplier order", async () => {
  const t = await paidOrder();
  const at = ful(t).hold_until + 1;
  t.env.FAULT_INJECT = "supplier_create_timeout";
  await assert.rejects(W.tick(t.env, P(t), at), /supplier_unavailable/);
  delete t.env.FAULT_INJECT;
  assert.equal(job(t).state, "submitting");
  // Inside the lease (same fake clock + 60 s): no second actor takes it.
  await assert.rejects(W.tick(t.env, P(t), at + 60), /supplier_unavailable/);
  assert.equal(creates(), 0);
  // Past the lease by the injected clock alone, without waiting in real time.
  assert.deepEqual(await W.tick(t.env, P(t), at + 121), { waiting: "supplier", stage: "accepted" });
  assert.equal(job(t).state, "submitted");
  assert.equal(creates(), 1);
});

const analytics = () => {
  const events = [];
  return { events, env: { ANALYTICS: { writeDataPoint: (d) => events.push(d.indexes[0]) } } };
};
const fulfilmentEvents = (a) => a.events.filter((e) => e === "order_shipped" || e === "order_delivered");

test("supplier reports out of order (shipped, in production, shipped): the status never goes back, one mail, one order_shipped event", async () => {
  const a = analytics();
  const t = await paidOrder({ env: a.env });
  const at = ful(t).hold_until + 1;
  const mail = mailer();
  await W.tick(t.env, P(t), at, { sendMail: mail });
  const id = job(t).supplier_order_id;
  const seen = [];
  for (const stage of ["shipped", "in_production", "shipped"]) {
    sup.advance(id, stage, stage === "shipped" ? { id: "shp_1" } : undefined);
    await W.tick(t.env, P(t), at + 60 * (seen.length + 1), { sendMail: mail });
    seen.push(order(t).status);
  }
  assert.deepEqual(seen, ["shipped", "shipped", "shipped"]);
  assert.equal(job(t).state, "shipped");
  assert.equal(mail.sent.length, 1);
  assert.deepEqual(fulfilmentEvents(a), ["order_shipped"]);
  sup.advance(id, "delivered");
  await W.tick(t.env, P(t), at + 600, { sendMail: mail });
  assert.deepEqual(fulfilmentEvents(a), ["order_shipped", "order_delivered"]);
});

test("order_shipped is counted once when a shipped order has a problem and comes back, or ships during a dispute", async () => {
  const a = analytics();
  const t = await paidOrder({ env: a.env });
  await W.tick(t.env, P(t), ful(t).hold_until + 1);
  const s = { kind: "supplier" };
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "shipped", s), "moved");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "needs_attention", s), "moved");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "shipped", s), "moved");
  assert.deepEqual(fulfilmentEvents(a), ["order_shipped"]);

  const b = analytics();
  const u = await paidOrder({ env: b.env });
  await W.tick(u.env, P(u), ful(u).hold_until + 1);
  await W.advanceOrderStatus(u.env, u.orderId, "disputed", { kind: "payment_webhook" });
  assert.equal(await W.advanceOrderStatus(u.env, u.orderId, "shipped", s), "resume_advanced");
  assert.equal(await W.advanceOrderStatus(u.env, u.orderId, "shipped", s), "noop");
  assert.deepEqual(fulfilmentEvents(b), ["order_shipped"]);
});

test("a job set to cancel_requested during the hold ends at the recheck: no supplier create, nothing under masters/ordered/", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  await W.tick(t.env, P(t), Math.floor(Date.now() / 1000));
  t.db.raw.prepare("UPDATE production_jobs SET state = 'cancel_requested' WHERE id = ?").run(t.jobId);
  assert.deepEqual(await W.steps.stepRecheck(t.env, P(t)), { end: true, reason: "job_cancelled" });
  assert.deepEqual(await W.tick(t.env, P(t), ful(t).hold_until + 1), { ended: "job_cancelled" });
  assert.equal(creates(), 0);
  assert.equal(await t.bucket.head(t.snap.ordered_master_key), null);
});

test("a replaced master leaves an order event with its code, an open master_unavailable problem and one alert", async () => {
  const t = await paidOrder({ masterInBucket: false, env: { ALERT_MOCK: "1" } });
  await t.bucket.put(t.snap.master_key, new TextEncoder().encode("different bytes"), { httpMetadata: { contentType: "image/png" } });
  W.mockAlerts.length = 0;
  await captureLogs(() => W.tick(t.env, P(t), ful(t).hold_until + 1));
  const ev = t.db.q("SELECT detail_json FROM order_events WHERE order_id = ? AND to_status = 'needs_attention'", t.orderId);
  assert.deepEqual(ev.map((e) => JSON.parse(e.detail_json)), [{ code: "master_hash_mismatch", failure_class: "asset" }]);
  assert.deepEqual(t.db.q("SELECT reason, detail_code FROM order_attention WHERE order_id = ?", t.orderId).map((r) => ({ ...r })), [{ reason: "master_unavailable", detail_code: "master_hash_mismatch" }]);
  assert.deepEqual(W.mockAlerts.map((x) => [x.summary, x.fields.check]), [["order_needs_attention", "master_unavailable"]]);
});
