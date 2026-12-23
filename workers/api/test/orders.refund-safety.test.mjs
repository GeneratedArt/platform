// REL-406 (#66), REL-506a (#67): no path refunds an order in full while its
// print can still be made. Fake payments, mock supplier (dedupe off, so a
// second create is a second order), synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", OPS_ACTION_TOKEN: TOKEN };
let sup, pay;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const quiet = async (f) => (await captureLogs(f)).result;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const hold = (t) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
const tick = (t, at) => quiet(() => W.tick(t.env, P(t), at).catch((e) => e));
const live = (t) => [...sup.orders.values()].filter((o) => o.reference === t.jobId && !o.cancelled).length;
const state = (t) => [
  t.db.q("SELECT status s FROM orders WHERE id = ?", t.orderId)[0].s,
  t.db.q("SELECT state s FROM production_jobs WHERE id = ?", t.jobId)[0].s,
  t.db.q("SELECT COALESCE(SUM(amount_minor), 0) n FROM refunds WHERE order_id = ? AND state <> 'cancelled'", t.orderId)[0].n,
  live(t),
];
const captured = (t) => t.db.q("SELECT captured_minor c FROM orders WHERE id = ?", t.orderId)[0].c;
const deadline = (t) => t.db.q("SELECT deadline_at d FROM order_attention WHERE order_id = ? AND resolved_at IS NULL", t.orderId)[0].d;
let n = 0;
const ops = (t, action, params) =>
  quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "refund safety (synthetic)", operator: "ops-test", idempotency_key: `safety-${++n}-12345678`, ...(params ? { params } : {}) } }));
const cancel = (t) => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": `cancel-${++n}-0123456789abcdef` }, body: {} }));

test("operator refund while the create is in flight: it waits, then the resumed submit orders nothing and the refund follows", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  await tick(t, hold(t) + 1);
  assert.deepEqual(state(t), ["submitting", "submitting", 0, 0]);
  const r = await ops(t, "refund");
  assert.deepEqual([r.status, r.json.result], [200, "supplier_cancel_pending"]);
  t.env.FAULT_INJECT = undefined;
  await tick(t, hold(t) + 800);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
  assert.equal(sup.count("createOrder"), 0, "no print ordered only to be cancelled");
});

test("the same when the lost create did reach the supplier: that order is cancelled before the refund", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "after_supplier_create_before_persist" } });
  await tick(t, hold(t) + 1);
  assert.equal(live(t), 1);
  assert.equal((await cancel(t)).status, 202);
  t.env.FAULT_INJECT = undefined;
  await tick(t, hold(t) + 800);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
  assert.equal(sup.count("createOrder"), 1);
  assert.equal(sup.count("cancelOrder"), 1);
});

test("an order refunded in full by any other route during its hold is never printed", async () => {
  const t = await paidOrder({ env: ENV });
  await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: captured(t), reason: "ops", requestedBy: "ops:test", dedupeKey: "elsewhere" }));
  await tick(t, hold(t) + 1);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
  assert.equal(sup.count("createOrder"), 0);
});

test("attention deadline, two supplier orders for one job: no refund, one page, however often it runs", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "after_supplier_create_before_persist" } });
  await tick(t, hold(t) + 1);
  sup.orders.set("dup", { ...structuredClone([...sup.orders.values()][0]), id: "dup" });
  t.env.FAULT_INJECT = undefined;
  await tick(t, hold(t) + 800);
  const d = deadline(t);
  for (const at of [d + 1, d + 301, d + 601]) assert.equal((await quiet(() => W.expireAttention(t.env, at))).blocked, 1);
  assert.deepEqual(state(t), ["needs_attention", "submitting", 0, 2]);
  assert.equal(W.mockAlerts.filter((a) => a.summary === "attention_deadline_blocked").length, 1);
});

test("attention deadline, one supplier order we never recorded: it is found and cancelled, then refunded", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "after_supplier_create_before_persist" } });
  await tick(t, hold(t) + 1);
  t.env.FAULT_INJECT = undefined;
  const s = t.db.q("SELECT master_key k, ordered_master_key o FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  await t.bucket.delete(s.k);
  await t.bucket.delete(s.o);
  await tick(t, hold(t) + 800);
  // The supplier does not answer at first: no refund on a guess.
  const d = deadline(t);
  sup.script.findOrdersByReference = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await quiet(() => W.expireAttention(t.env, d + 1))).blocked, 1);
  assert.deepEqual(state(t), ["needs_attention", "submitting", 0, 1]);
  delete sup.script.findOrdersByReference;
  assert.equal((await quiet(() => W.expireAttention(t.env, d + 301))).auto_refunded, 1);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
});

test("a refused deadline that the operator extends asks the supplier again", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  sup.flag([...sup.orders.keys()][0], { has_issue: true });
  await tick(t, hold(t) + 3600);
  sup.script.cancelOrder = () => ({ accepted: false, reason: "not_cancellable" });
  assert.equal((await quiet(() => W.expireAttention(t.env, deadline(t) + 1))).blocked, 1);
  assert.equal((await quiet(() => W.expireAttention(t.env, deadline(t) + 301))).blocked, 1);
  assert.equal(sup.count("cancelOrder"), 1, "one try per deadline");
  delete sup.script.cancelOrder;
  assert.equal((await ops(t, "extend_deadline", { hours: 24 })).status, 200);
  assert.equal((await quiet(() => W.expireAttention(t.env, deadline(t) + 1))).auto_refunded, 1);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
});

test("operator partial refund on a live print refunds that amount and leaves the print alone", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  const r = await ops(t, "refund", { amount_minor: 100 });
  assert.deepEqual([r.status, r.json.result], [200, "refund_requested"]);
  assert.deepEqual(state(t), ["in_production", "submitted", 100, 1]);
  assert.equal(sup.count("cancelOrder"), 0);
});

test("closing the job of a paid order opens an attention row, so it ends in a reprint or a refund", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await ops(t, "close_job")).status, 200);
  assert.deepEqual(state(t), ["needs_attention", "cancelled", 0, 0]);
  assert.equal((await quiet(() => W.expireAttention(t.env, deadline(t) + 1))).auto_refunded, 1);
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
});

test("a buyer cannot cancel a free reprint of a delivered print into a refund; the operator can", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s, "delivered");
  await tick(t, hold(t) + 99);
  assert.equal((await ops(t, "reprint")).status, 200);
  const page = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie }));
  assert.equal(page.json.order.actions.can_cancel, false);
  const r = await cancel(t);
  assert.deepEqual([r.status, r.json.reason], [409, "delivered"]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds")[0].n, 0);
  assert.equal((await ops(t, "refund")).json.result, "refund_requested");
  assert.deepEqual(t.db.q("SELECT state s FROM production_jobs ORDER BY seq").map((x) => x.s), ["delivered", "cancelled"]);
});

test("the supplier accepts a cancel and then stops answering: the buyer gets 202, and one stuck order does not hold up the next", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  sup.script.cancelOrder = () => ({ accepted: true });
  sup.script.getOrder = () => { throw new W.SupplierError("unavailable"); };
  const r = await cancel(t);
  assert.deepEqual([r.status, r.json.outcome], [202, "cancel_pending"]);
  assert.equal(await quiet(() => W.settleOpenCancellations(t.env)), 1);
  assert.equal(state(t)[2], 0, "no refund before the supplier shows it cancelled");
  delete sup.script.getOrder;
  delete sup.script.cancelOrder;
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.deepEqual(state(t), ["refund_pending", "cancelled", captured(t), 0]);
});

test("a dispute that opens while a cancel is pending: no supplier cancel, no refund and no error until it closes", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  await tick(t, hold(t) + 1);
  assert.equal((await cancel(t)).status, 202);
  await quiet(() => W.applyDisputeEvent(t.env, pay.dispute(t.db.q("SELECT payment_intent_id p FROM orders WHERE id = ?", t.orderId)[0].p)));
  const { result, lines } = await captureLogs(() => W.settleOpenCancellations(t.env));
  assert.equal(result, 1);
  assert.ok(!lines.some((l) => /cancel_settle_failed/.test(typeof l === "string" ? l : JSON.stringify(l))));
  assert.equal(sup.count("cancelOrder"), 0);
  assert.equal(state(t)[2], 0);
});
