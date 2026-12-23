// REL-410 (#61), #62, #64, #66: money that moves at the provider while we
// wait, and prints that are no longer owed. One test per finding of the
// second review. Fake payments, mock supplier, synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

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
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at, rowid", t.orderId);
const hold = (t) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
const tick = (t, at) => quiet(() => W.tick(t.env, P(t), at).catch((e) => e));
const returned = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);
const ask = (t, amountMinor, o = {}) => quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor, reason: "ops", requestedBy: "ops:test", ...o }));
// The provider takes no refund for now, so a new row waits in `created`.
const down = () => { pay.script.createRefund = () => { throw new W.PaymentError("unavailable", "down"); }; };
const back = () => { delete pay.script.createRefund; };
let n = 0;
const ops = (t, action, params) =>
  quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "refund review (synthetic)", operator: "ops-test", idempotency_key: `review-${++n}-12345678`, ...(params ? { params } : {}) } }));
const cancel = (t) => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": `cancel-${++n}-0123456789abcdef` }, body: {} }));
// A refund made by hand in the provider dashboard, and its webhook.
async function dashboard(t, amount) {
  const r = pay.dashboardRefund(order(t).payment_intent_id, amount);
  await quiet(() => deliver(t, "refund.created", r.id));
  return r;
}
async function dispute(t) {
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  return d;
}
async function close(t, d, status) {
  pay.setDispute(d.id, status);
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
}

test("a waiting partial refund that was made by hand meanwhile is not sent a second time", async () => {
  const t = await paidOrder({ env: ENV });
  down();
  const row = await ask(t, 300);
  assert.equal(row.state, "created");
  await dashboard(t, 300);
  back();
  await quiet(() => W.executeRefund(t.env, t.env.CONSUMER_DB, row.id));
  assert.equal(returned(), 300, "the buyer gets the amount once");
  assert.deepEqual(refunds(t).map((r) => [r.state, r.failure_code]), [["failed", "provider_refunded_first"], ["succeeded", null]]);
  assert.equal(order(t).refunded_minor, 300);
});

test("a finished refund the bank sends back: the order reopens, someone is told, and it can be paid again", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await cancel(t)).status, 200);
  const first = refunds(t)[0];
  pay.setRefund(first.provider_refund_id, "succeeded");
  await quiet(() => deliver(t, "refund.updated", first.provider_refund_id));
  assert.equal(order(t).status, "refunded");
  pay.setRefund(first.provider_refund_id, "failed", "lost_or_stolen_card");
  W.mockAlerts.length = 0;
  for (let i = 0; i < 2; i++) await quiet(() => deliver(t, "refund.failed", first.provider_refund_id));
  assert.deepEqual([order(t).status, order(t).refunded_minor], ["refund_failed", 0]);
  assert.deepEqual(refunds(t).map((r) => [r.state, r.failure_code]), [["failed", "lost_or_stolen_card"]]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND to_status = 'refund_failed'", t.orderId)[0].n, 1);
  const again = await ask(t, order(t).captured_minor);
  assert.equal(again.state, "pending");
  assert.equal(order(t).status, "refund_pending");
});

test("a partial refund the bank sends back is owed again; the print goes on", async () => {
  const t = await paidOrder({ env: ENV });
  const row = await ask(t, 300);
  pay.setRefund(row.provider_refund_id, "succeeded");
  await quiet(() => deliver(t, "refund.updated", row.provider_refund_id));
  assert.equal(order(t).refunded_minor, 300);
  const status = order(t).status;
  pay.setRefund(row.provider_refund_id, "failed", "declined");
  await quiet(() => deliver(t, "refund.failed", row.provider_refund_id));
  assert.deepEqual([order(t).status, order(t).refunded_minor, refunds(t)[0].state], [status, 0, "failed"]);
});

test("cancel when the provider already returned a part: the buyer gets exactly the rest, and is told that amount", async () => {
  const t = await paidOrder({ env: ENV });
  const captured = order(t).captured_minor;
  pay.dashboardRefund(order(t).payment_intent_id, 300); // its webhook never came
  const r = await cancel(t);
  assert.equal(r.status, 200);
  assert.equal(returned(), captured);
  assert.deepEqual([r.json.refund.state, r.json.refund.amount_minor], ["refund_pending", captured - 300]);
  assert.equal(order(t).status, "refund_pending");
});

test("the rest is still owed when only a part came back by hand: the failed refund stays in the queue", async () => {
  const t = await paidOrder({ env: ENV });
  down();
  const row = await ask(t, 500);
  await dashboard(t, 200);
  back();
  await quiet(() => W.executeRefund(t.env, t.env.CONSUMER_DB, row.id));
  const open = () => t.db.q(`SELECT o.id FROM orders o WHERE o.id = ? AND ${W.REFUND_FAILED_OPEN_SQL}`, t.orderId).length;
  assert.equal(open(), 1, "300 is missing");
  await dashboard(t, 300);
  assert.equal(open(), 0);
});

test("everything returned by hand while a partial refund waited: no print", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) - 60);
  down();
  await ask(t, 300);
  await dashboard(t, order(t).captured_minor);
  await tick(t, hold(t) + 1);
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(job(t).state, "cancelled");
  assert.equal(order(t).refunded_minor, order(t).captured_minor);
  assert.equal(order(t).status, "refunded");
});

test("an unanswered create, then the payment is returned in full: the retry orders nothing", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  await tick(t, hold(t) + 1);
  assert.equal(job(t).state, "submitting");
  pay.dashboardRefund(order(t).payment_intent_id, order(t).captured_minor); // no webhook yet
  t.env.FAULT_INJECT = undefined;
  await tick(t, hold(t) + 800);
  assert.equal(sup.count("createOrder"), 0);
  assert.deepEqual([job(t).state, order(t).status], ["cancelled", "refunded"]);
});

for (const [status, jobState] of [["won", "held"], ["lost", "cancelled"]])
  test(`an unanswered create, then a dispute that is ${status}: nothing is ordered while the bank decides`, async () => {
    const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
    await tick(t, hold(t) + 1);
    const d = await dispute(t);
    t.env.FAULT_INJECT = undefined;
    if (status === "lost") await close(t, d, status);
    await quiet(() => W.runSweeper(t.env, { now: hold(t) + 7200 }));
    if (status === "won") await close(t, d, status);
    assert.equal(sup.count("createOrder"), 0);
    assert.equal(job(t).state, jobState);
    assert.equal(order(t).status, status === "won" ? "needs_attention" : "disputed");
    // A won dispute leaves the print to a person, with a deadline.
    if (status === "won") assert.equal(t.db.q("SELECT COUNT(*) n FROM order_attention WHERE order_id = ? AND resolved_at IS NULL", t.orderId)[0].n, 1);
  });

test("the supplier drops the print during a dispute that is won: refunded, not in production for ever", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  assert.equal(order(t).status, "in_production");
  const d = await dispute(t);
  await quiet(() => sup.cancelOrder(job(t).supplier_order_id));
  await tick(t, hold(t) + 3600);
  assert.equal(job(t).state, "failed");
  await close(t, d, "won");
  assert.equal(order(t).status, "refund_pending");
  assert.equal(returned(), order(t).captured_minor);
});

test("an operator is told when the refund was stopped, not that it was requested", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  pay.dashboardRefund(order(t).payment_intent_id, 200);
  const r = await ops(t, "refund", { amount_minor: 300 });
  assert.equal(r.status, 409);
  assert.equal(returned(), 200);
});

test("a cancellation waiting on the supplier when the dispute is lost closes once, with no refund", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await cancel(t)).status, 202);
  const d = await dispute(t);
  await close(t, d, "lost");
  delete sup.script.cancelOrder;
  const now = Math.floor(Date.now() / 1000);
  for (const at of [now + 600, now + 1200]) await quiet(() => W.settleOpenCancellations(t.env, at));
  assert.equal(t.db.q("SELECT state FROM order_cancellations WHERE order_id = ?", t.orderId)[0].state, "confirmed");
  assert.deepEqual([order(t).status, returned()], ["disputed", 0]);
});

test("confirmed cancellations with nothing left to refund do not fill the batch; an unlinked refund is still linked", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await cancel(t)).status, 200);
  const row = () => t.db.q("SELECT * FROM order_cancellations WHERE order_id = ?", t.orderId)[0];
  const settle = () => quiet(() => W.settleOpenCancellations(t.env, Math.floor(Date.now() / 1000) + 600));
  t.db.raw.prepare("UPDATE order_cancellations SET refund_id = NULL, mail_state = 'sent' WHERE order_id = ?").run(t.orderId);
  assert.equal(await settle(), 1);
  assert.equal(row().refund_id, refunds(t)[0].id);
  // Returned by some other route: no refund of its own, now or later.
  t.db.raw.prepare("UPDATE refunds SET dedupe_key = NULL WHERE order_id = ?").run(t.orderId);
  t.db.raw.prepare("UPDATE order_cancellations SET refund_id = NULL WHERE order_id = ?").run(t.orderId);
  assert.equal(await settle(), 0);
  assert.equal(refunds(t).length, 1);
});

test("everything returned in the dashboard while a cancel waits for the supplier: the order ends as refunded", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await cancel(t)).status, 202);
  delete sup.script.cancelOrder;
  await dashboard(t, order(t).captured_minor);
  const settle = (s) => quiet(() => W.settleOpenCancellations(t.env, Math.floor(Date.now() / 1000) + s));
  await settle(0);
  assert.equal(order(t).status, "refunded");
  assert.equal(returned(), order(t).captured_minor);
  assert.equal(await settle(300), 0);
});

test("a resumed create stores the hashes of the links it sends", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  await tick(t, hold(t) + 1);
  const read = () => t.db.q("SELECT asset_token_hash a, callback_token_hash c FROM supplier_jobs WHERE job_id = ?", t.jobId)[0];
  const before = read();
  t.db.raw.prepare("UPDATE supplier_jobs SET token_version = token_version + 1, asset_token_hash = 'revoked', callback_token_hash = 'revoked' WHERE job_id = ?").run(t.jobId);
  t.env.FAULT_INJECT = undefined;
  await tick(t, hold(t) + 800);
  assert.equal(job(t).state, "submitted");
  assert.match(read().a, /^[0-9a-f]{64}$/);
  assert.notEqual(read().a, before.a);
});
