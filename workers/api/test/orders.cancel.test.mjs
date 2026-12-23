// REL-406 (#66): conditional cancellation, supplier-confirmed refunds and
// the single fail-safe refund. Mock supplier, fake payments, local D1.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, seedAccount, seedSession, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let sup, pay, sent;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  sent = [];
  mailEnvs = [];
  W.registerOrderMailer(null);
});
let mailEnvs = [];
const mailOn = () => W.registerOrderMailer(async (m, env) => (sent.push(m), mailEnvs.push(env), { ok: true }));

const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.orderId);
const cx = (t) => t.db.q("SELECT * FROM order_cancellations WHERE order_id = ?", t.orderId);
const holdUntil = (t) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
let keyN = 0;
const newKey = () => `k-${++keyN}-0123456789abcdef`;
const cancel = (t, key = newKey(), opts = {}) =>
  captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": key }, body: { reason_code: "changed_mind" }, ...opts })).then((r) => r.result);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

async function submitted(t) {
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  assert.equal(job(t).state, "submitted");
}

test("cancel during the hold: 200, one refund under refund:{row}, same key replays the body, one order_cancelled mail", async () => {
  const t = await paidOrder();
  mailOn();
  const key = newKey();
  const r = await cancel(t, key);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { outcome: "cancelled", refund: { state: "refund_pending", amount_minor: order(t).captured_minor, currency: order(t).currency } });
  assert.equal(job(t).state, "cancelled");
  assert.equal(order(t).status, "refund_pending");
  const [row] = refunds(t);
  assert.equal(row.reason, "cancelled");
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(pay.calls.find((c) => c.op === "createRefund").input.idempotencyKey, `refund:${row.id}`);
  const again = await cancel(t, key);
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, r.json);
  assert.equal(refunds(t).length, 1);
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(sent.filter((m) => m.template === "order_cancelled").length, 1);
  assert.equal(sent[0].idempotencyKey, `cancelled:${t.orderId}`);
  assert.deepEqual(Object.keys(sent[0].params).sort(), ["currency", "order_number", "refund_minor", "status_url"]);
  // The sender gets env as its second argument: S06's adapter (#189) needs
  // env.CONSUMER_DB and answers no_env without it.
  assert.equal(mailEnvs.at(-1), t.env);
  // A new key after it is done: refused, nothing new.
  const late = await cancel(t);
  assert.equal(late.status, 409);
  assert.equal(late.json.reason, "already_cancelled_or_refunded");
  // The workflow then ends without touching the supplier.
  assert.ok((await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1))).ended);
  assert.equal(sup.count("createOrder"), 0);
});

test("submitted job, supplier accepts: no refund until a re-fetch shows the cancel, then exactly one", async () => {
  const t = await paidOrder();
  await submitted(t);
  sup.script.cancelOrder = () => ({ accepted: true }); // accepted, not yet cancelled
  const r = await cancel(t);
  assert.equal(r.status, 202);
  assert.equal(cx(t)[0].state, "supplier_cancel_pending");
  assert.equal(order(t).status, "cancel_requested");
  assert.equal(refunds(t).length, 0);
  // A supplier observation does not undo the pending cancel.
  sup.advance(job(t).supplier_order_id, "accepted");
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(refunds(t).length, 0);
  sup.flag(job(t).supplier_order_id, { cancelled: true });
  await quiet(() => W.settleOpenCancellations(t.env));
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(cx(t)[0].state, "confirmed");
  assert.equal(job(t).state, "cancelled");
  assert.equal(refunds(t).length, 1);
  assert.equal(order(t).status, "refund_pending");
});

test("submitted job, supplier refuses (in production): 409 cancel_refused, no refund, order unchanged", async () => {
  const t = await paidOrder();
  await submitted(t);
  sup.advance(job(t).supplier_order_id, "in_production");
  const before = order(t).status;
  const r = await cancel(t);
  assert.equal(r.status, 409);
  assert.deepEqual([r.json.error, r.json.reason, r.json.next], ["cancel_refused", "in_production", "report_problem"]);
  assert.equal(refunds(t).length, 0);
  assert.equal(order(t).status, before);
  assert.equal(cx(t)[0].state, "refused");
});

test("supplier cancel times out: stays supplier_cancel_pending with no refund; a later settle that observes the cancel refunds once", async () => {
  const t = await paidOrder();
  await submitted(t);
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable", "timeout"); };
  const r = await cancel(t);
  assert.equal(r.status, 202);
  assert.equal(cx(t)[0].state, "supplier_cancel_pending");
  assert.equal(refunds(t).length, 0);
  delete sup.script.cancelOrder;
  await quiet(() => W.settleOpenCancellations(t.env));
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(cx(t)[0].state, "confirmed");
  assert.equal(refunds(t).length, 1);
  assert.equal(pay.count("createRefund"), 1);
});

test("fail-safe: a supplier-side cancel we did not ask for fails the job; onJobFailed, autoRefund and sweepFailedJobs give one refund", async () => {
  const t = await paidOrder();
  await submitted(t);
  sup.flag(job(t).supplier_order_id, { cancelled: true });
  assert.deepEqual(await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 7200)), { ended: "supplier_cancelled" });
  assert.equal(job(t).state, "failed");
  await quiet(() => Promise.all([W.onJobFailed(t.env, t.jobId, "supplier_cancelled"), W.autoRefund(t.env, t.orderId, "supplier_failure", t.jobId), W.sweepFailedJobs(t.env)]));
  await quiet(() => W.sweepFailedJobs(t.env));
  assert.equal(refunds(t).length, 1);
  assert.equal(refunds(t)[0].reason, "supplier_failure");
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM auto_refunds WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.equal(order(t).status, "refund_pending");
});

test("a recoverable submit rejection is left to attention (#67): sweepFailedJobs does not refund it", async () => {
  const t = await paidOrder();
  t.db.raw.prepare("UPDATE production_jobs SET state = 'failed', last_error_code = 'rejected_address' WHERE id = ?").run(t.jobId);
  await quiet(() => W.sweepFailedJobs(t.env));
  assert.equal(refunds(t).length, 0);
});

test("dispute opened by a signed webhook: cancel is 409 dispute_open; autoRefund creates nothing and raises auto_refund_blocked", async () => {
  const t = await paidOrder();
  const d = pay.dispute(order(t).payment_intent_id);
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  assert.equal(order(t).status, "disputed");
  const before = JSON.stringify(order(t));
  const r = await cancel(t);
  assert.equal(r.status, 409);
  assert.deepEqual([r.json.error, r.json.reason], ["cancel_refused", "dispute_open"]);
  assert.equal(JSON.stringify(order(t)), before);
  const { result, lines } = await captureLogs(() => W.autoRefund(t.env, t.orderId, "supplier_failure", t.jobId));
  assert.equal(result, "blocked");
  assert.ok(lines.some((l) => l.includes('"event":"alert_auto_refund_blocked"')));
  assert.equal(refunds(t).length, 0);
});

test("authorisation: guest, another member, status-link cookie only, a foreign Origin and no Origin change nothing", async () => {
  const t = await paidOrder();
  const guest = seedSession(t.db, seedAccount(t.db, "guest"));
  const other = seedSession(t.db, seedMember(t.db, "other@example.test"));
  const tok = /#t=([A-Za-z0-9_-]{43})$/.exec(await W.mintStatusLink(t.env, t.orderId))[1];
  const ex = await quiet(() => t.call("POST", "/v1/orders/link/exchange", { body: { token: tok }, ip: "198.51.100.9" }));
  const linkCookie = ex.setCookies.find((c) => c.startsWith("__Host-ga_o=")).split(";")[0];
  const cases = [
    [{ cookie: guest.cookie }, 403, "member_required"],
    [{ cookie: other.cookie }, 404, "not_found"],
    [{ cookie: linkCookie }, 401, "unauthenticated"],
    [{ cookie: t.cookie, origin: "https://evil.example" }, 403, null],
    [{ cookie: t.cookie, origin: null }, 403, null],
  ];
  const before = JSON.stringify([order(t), job(t)]);
  for (const [opts, status, error] of cases) {
    const r = await cancel(t, newKey(), opts);
    assert.equal(r.status, status, JSON.stringify(opts));
    if (error) assert.equal(r.json.error, error);
  }
  assert.equal(cx(t).length, 0);
  assert.equal(JSON.stringify([order(t), job(t)]), before);
  assert.equal(job(t).state, "queued");
  assert.equal(refunds(t).length, 0);
});

test("GET /v1/orders/:id: actions.can_cancel only for the owner while queued; cancellation state shown", async () => {
  const t = await paidOrder();
  const g = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie }));
  assert.deepEqual(g.json.order.actions, { can_cancel: true, cancel_until: holdUntil(t), can_fix_address: false, can_report: true });
  assert.equal(g.json.order.cancellation, null);
  await cancel(t);
  const g2 = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie }));
  assert.deepEqual(g2.json.order.actions, { can_cancel: false, cancel_until: null, can_fix_address: false, can_report: true });
  assert.deepEqual(g2.json.order.cancellation, { state: "confirmed", refusal_reason: null });
});

test("an unpaid order is 409 not_paid; a missing Idempotency-Key is 400", async () => {
  const t = await paidOrder({ deliver: false });
  assert.equal((await cancel(t)).json.error, "not_paid");
  const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, body: {} }));
  assert.equal(r.status, 400);
});

test("order_cancelled template: closed params, https status link without a query token", () => {
  assert.throws(() => W.orderCancelled.validate({ order_number: "GA-1", refund_minor: 1, currency: "EUR", status_url: "https://x.test/o", email: "a" }), /unknown_param/);
  assert.throws(() => W.orderCancelled.validate({ order_number: "GA-1", refund_minor: 1, currency: "EUR", status_url: "https://x.test/o?t=abc" }), /bad_param/);
  const m = W.orderCancelled.render(W.orderCancelled.validate({ order_number: "GA-1", refund_minor: 1345, currency: "EUR", status_url: "https://x.test/o#t=x" }));
  assert.match(m.text, /13\.45 EUR/);
});
