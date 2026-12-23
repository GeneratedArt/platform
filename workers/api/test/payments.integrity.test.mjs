// REL-403/404/410 (#59, #60, #61): interleavings that lost money, a refund or
// a dispute. Signed webhooks over the real router, the fake payment provider,
// synthetic orders.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver, providerEvent } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay, sup;
beforeEach(() => {
  W.resetFakePayments((pay = new W.FakePayments()));
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.registerOrderMailer(null);
});
const quiet = async (f) => (await captureLogs(f)).result;
const now = () => Math.floor(Date.now() / 1000);
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ? ORDER BY rowid", t.orderId);
const disputes = (t) => t.db.q("SELECT id, status, payment_intent_id FROM disputes WHERE order_id = ?", t.orderId);
const hooks = (t, like) => t.db.q("SELECT outcome FROM webhook_events WHERE type LIKE ?", like).map((x) => x.outcome);
const refund = (t, amountMinor, x = {}) => quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor, reason: "ops", requestedBy: "ops:test", ...x }));
const event = (t, type, id, extra) => quiet(() => deliver(t, type, id, extra));
const hold = (t) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
const tick = (t, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at));
const providerTotal = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);
async function cancelled(t) {
  await W.advanceOrderStatus(t.env, t.orderId, "cancel_requested", { kind: "customer" });
  await W.advanceOrderStatus(t.env, t.orderId, "cancelled", { kind: "system" });
}
// A second payment for the same order, from an older attempt.
async function second(t) {
  const s = await pay.createCheckoutSession({ idempotencyKey: `x2${t.orderId}`, orderId: t.orderId, attemptNo: 2, unitAmountMinor: t.snap.item_minor, shippingAmountMinor: t.snap.shipping_minor, currency: t.snap.currency, expiresAt: 9e9 });
  t.db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, session_id, idempotency_key, status, created_at) VALUES (?, ?, 2, 'fake', ?, ?, 'expired', 1)").run(`a2${t.orderId}`, t.orderId, s.id, `checkout:${t.orderId}:2`);
  return { sid: s.id, pi: pay.complete(s.id).paymentIntentId };
}
// Another writer moves the order version just before a batch that matches.
function bumpBefore(t, re, times = 1) {
  const orig = t.db.batch.bind(t.db);
  t.db.batch = async (stmts) => {
    if (times > 0 && stmts.some((s) => re.test(s.sql))) {
      times--;
      t.db.raw.prepare("UPDATE orders SET version = version + 1 WHERE id = ?").run(t.orderId);
    }
    return orig(stmts);
  };
}

test("claim: another write between the read and the batch never turns a good payment into a refund", async () => {
  const t = await paidOrder({ deliver: false });
  bumpBefore(t, /sealed_at = \?/, 2);
  await quiet(() => t.deliverWebhook());
  assert.equal(order(t).captured_minor, 1345);
  assert.notEqual(order(t).status, "paid_unfulfillable");
  assert.equal(refunds(t).length, 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM production_jobs WHERE order_id = ?", t.orderId)[0].n, 1);
});

test("claim: the same for a payment that must be refunded: it is refunded once, never stranded", async () => {
  const t = await paidOrder({ deliver: false, complete: { amount: 1 } });
  bumpBefore(t, /'unfulfillable'/, 1);
  await quiet(() => t.deliverWebhook());
  assert.deepEqual(refunds(t).map((r) => [r.reason, r.amount_minor]), [["unfulfillable", 1]]);
  assert.equal(order(t).payment_intent_id, refunds(t)[0].payment_intent_id);
  assert.equal(pay.refunds.size, 1);
});

test("a refund whose answer was lost survives a dispute: it is recorded, and still counts afterwards", async () => {
  const t = await paidOrder();
  const cap = order(t).captured_minor;
  pay.dropRefundResponses = 1;
  await refund(t, cap - 100);
  assert.equal(refunds(t)[0].state, "created");
  const d = pay.dispute(order(t).payment_intent_id);
  await event(t, "charge.dispute.created", d.id);
  assert.equal(order(t).status, "disputed");
  assert.equal(refunds(t)[0].state, "pending");
  pay.setRefund([...pay.refunds.keys()][0], "succeeded");
  await event(t, "refund.updated", [...pay.refunds.keys()][0]);
  assert.equal(order(t).refunded_minor, cap - 100);
  pay.setDispute(d.id, "won");
  await event(t, "charge.dispute.closed", d.id);
  await assert.rejects(refund(t, 101), (e) => e.code === "refund_exceeds_captured");
  assert.ok(providerTotal() <= cap);
});

test("the same when the provider could not be asked: the refund is recorded once the dispute has closed", async () => {
  const t = await paidOrder();
  pay.dropRefundResponses = 1;
  await refund(t, 100);
  const id = [...pay.refunds.keys()][0];
  const d = pay.dispute(order(t).payment_intent_id);
  pay.script.listRefunds = () => { throw new W.PaymentError("unavailable"); };
  await event(t, "charge.dispute.created", d.id);
  delete pay.script.listRefunds;
  assert.equal(refunds(t)[0].state, "cancelled");
  pay.setRefund(id, "succeeded");
  await event(t, "refund.updated", id);
  assert.deepEqual(hooks(t, "refund.%"), ["deferred"]);
  pay.setDispute(d.id, "won");
  await event(t, "charge.dispute.closed", d.id);
  await quiet(() => W.runSweeper(t.env));
  assert.deepEqual(hooks(t, "refund.%"), ["claimed"]);
  assert.equal(order(t).refunded_minor, 100);
  assert.deepEqual(refunds(t).map((r) => r.state), ["cancelled", "succeeded"]);
});

test("events that arrive while refunds are switched off are applied when they are back on, by the sweeper alone", async () => {
  const t = await paidOrder({ env: { REFUNDS_ENABLED: "0" } });
  const d = pay.dispute(order(t).payment_intent_id);
  const raw = providerEvent("charge.dispute.created", d.id);
  await event(t, raw);
  t.db.raw.prepare("UPDATE webhook_events SET received_at = received_at - 10 * 86400 WHERE type LIKE 'charge.dispute%'").run();
  await quiet(() => W.runSweeper(t.env));
  assert.equal(disputes(t).length, 0, "still off");
  t.env.REFUNDS_ENABLED = "1";
  await quiet(() => W.runSweeper(t.env));
  assert.equal(order(t).status, "disputed");
  assert.equal(disputes(t).length, 1);
  await event(t, raw);
  assert.deepEqual(hooks(t, "charge.dispute%"), ["claimed"]);
});

test("a dispute that arrives before the paid claim is applied with the claim: nothing is sent to print", async () => {
  const t = await paidOrder({ deliver: false });
  const pi = pay.sessions.get(t.sid).paymentIntentId;
  const d = pay.dispute(pi);
  await event(t, "charge.dispute.created", d.id);
  assert.deepEqual(hooks(t, "charge.dispute%"), ["deferred"]);
  await quiet(() => t.deliverWebhook());
  assert.equal(order(t).status, "disputed");
  assert.deepEqual(hooks(t, "charge.dispute%"), ["claimed"]);
  assert.equal(t.db.q("SELECT state FROM production_jobs WHERE order_id = ?", t.orderId)[0].state, "held");
});

test("an event for a payment we never see is retried, then given up after three days", async () => {
  const t = await paidOrder();
  const d = pay.dispute("pi_elsewhere");
  await event(t, "charge.dispute.created", d.id);
  await quiet(() => W.runSweeper(t.env));
  assert.deepEqual(hooks(t, "charge.dispute%"), ["deferred"]);
  t.db.raw.prepare("UPDATE webhook_events SET received_at = received_at - 4 * 86400 WHERE type LIKE 'charge.dispute%'").run();
  await quiet(() => W.runSweeper(t.env));
  assert.deepEqual(hooks(t, "charge.dispute%"), ["ignored"]);
});

test("a dispute on a second payment stops its refund and leaves the order alone; lost closes it, won sends it", async () => {
  for (const [end, state, sent] of [["lost", "cancelled", 0], ["won", "pending", 1]]) {
    const t = await paidOrder();
    const before = pay.refunds.size;
    const { sid, pi } = await second(t);
    pay.script.createRefund = () => { throw new W.PaymentError("unavailable"); };
    await event(t, "checkout.session.completed", sid);
    delete pay.script.createRefund;
    const d = pay.dispute(pi);
    await event(t, "charge.dispute.created", d.id);
    assert.deepEqual(disputes(t).map((x) => x.payment_intent_id), [pi]);
    assert.notEqual(order(t).status, "disputed");
    assert.equal(await quiet(() => W.executeRefund(t.env, t.db, refunds(t)[0].id)), "deferred");
    assert.equal(pay.refunds.size, before);
    pay.setDispute(d.id, end);
    await event(t, "charge.dispute.closed", d.id);
    if (end === "won") await quiet(() => W.executeRefund(t.env, t.db, refunds(t)[0].id));
    assert.equal(refunds(t)[0].state, state, end);
    assert.equal(pay.refunds.size, before + sent, end);
    assert.equal(order(t).dispute_outcome, null);
  }
});

test("a refund the provider refuses for good closes, so it is not retried for ever and an operator can ask again", async () => {
  const t = await paidOrder();
  await cancelled(t);
  pay.script.createRefund = () => { throw new W.PaymentError("invalid_request", "refused", 400); };
  const r = await refund(t, order(t).captured_minor);
  assert.deepEqual([r.state, r.failure_code], ["failed", "provider_refused"]);
  const calls = pay.count("createRefund");
  t.db.raw.prepare("UPDATE refunds SET created_at = created_at - 7200").run();
  await quiet(() => W.runSweeper(t.env));
  assert.equal(pay.count("createRefund"), calls);
  delete pay.script.createRefund;
  assert.equal((await refund(t, order(t).captured_minor)).state, "pending");
  assert.equal(order(t).status, "refund_pending");
});

test("a refund the database lost (a restore) is found at the provider: imported, not paid twice", async () => {
  // Partial: the same request again must not pay a second time.
  const t = await paidOrder();
  await refund(t, 100, { dedupeKey: "ops:one" });
  t.db.raw.prepare("DELETE FROM refunds").run();
  t.db.raw.prepare("UPDATE orders SET refunded_minor = 0").run();
  const again = await refund(t, 100, { dedupeKey: "ops:one" });
  assert.deepEqual([again.state, again.failure_code], ["failed", "unrecorded_provider_refund"]);
  assert.equal(pay.refunds.size, 1);
  assert.deepEqual(refunds(t).map((r) => [r.state, r.amount_minor]).sort(), [["failed", 100], ["pending", 100]]);
  // Full: the order ends as refunded.
  const u = await paidOrder();
  await cancelled(u);
  const first = await refund(u, order(u).captured_minor);
  pay.setRefund(first.provider_refund_id, "succeeded");
  u.db.raw.prepare("DELETE FROM refunds").run();
  await refund(u, order(u).captured_minor);
  assert.equal(pay.refunds.size, 2, "one per order");
  assert.equal(order(u).refunded_minor, order(u).captured_minor);
});

test("a refund that finishes during a dispute ends the order when the dispute is won", async () => {
  const t = await paidOrder();
  await cancelled(t);
  const r = await refund(t, order(t).captured_minor);
  const d = pay.dispute(order(t).payment_intent_id);
  await event(t, "charge.dispute.created", d.id);
  pay.setRefund(r.provider_refund_id, "succeeded");
  await event(t, "refund.updated", r.provider_refund_id);
  pay.setDispute(d.id, "won");
  await event(t, "charge.dispute.closed", d.id);
  assert.equal(order(t).status, "refunded");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_attention")[0].n, 0);
});

test("a dispute won while the print was held: the operator can resubmit it, and it has a deadline", async () => {
  const t = await paidOrder();
  const d = pay.dispute(order(t).payment_intent_id);
  await event(t, "charge.dispute.created", d.id);
  pay.setDispute(d.id, "won");
  await event(t, "charge.dispute.closed", d.id);
  assert.equal(order(t).status, "needs_attention");
  assert.equal(t.db.q("SELECT detail_code c FROM order_attention WHERE resolved_at IS NULL")[0].c, "dispute_closed");
  await quiet(() => W.resubmit(t.env, t.orderId, { by: "ops" }));
  await tick(t, Math.max(hold(t), now()) + 1);
  assert.equal(order(t).status, "in_production");
});

test("two disputes: winning one while the other is open, or after the other was lost, does not release the order", async () => {
  const t = await paidOrder();
  await tick(t, hold(t) + 1);
  const pi = order(t).payment_intent_id;
  const [a, b, c] = [100, 200, 300].map((amountMinor) => pay.dispute(pi, { amountMinor }));
  for (const d of [a, b, c]) await event(t, "charge.dispute.created", d.id);
  const close = async (d, how) => { pay.setDispute(d.id, how); await event(t, "charge.dispute.closed", d.id); };
  await close(a, "won");
  assert.equal(order(t).status, "disputed");
  await close(b, "lost");
  await close(c, "won");
  assert.deepEqual([order(t).status, order(t).dispute_outcome], ["disputed", "lost"]);
});

test("another address typed on the payment page holds the print until the buyer or an operator settles it", async () => {
  const t = await paidOrder({ complete: { address: { line1: "Andere Strasse 9", postal_code: "10115", city: "Berlin", country: "DE" } } });
  await tick(t, hold(t) + 1);
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(order(t).status, "needs_attention");
  const a = t.db.q("SELECT * FROM order_attention")[0];
  assert.deepEqual([a.reason, a.detail_code], ["address", "address_mismatch"]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM notifications WHERE kind = 'order_issue_action_needed'")[0].n, 1);
  await quiet(() => W.resubmit(t.env, t.orderId, { by: "ops" }));
  await tick(t, Math.max(hold(t), now()) + 1);
  assert.equal(sup.count("createOrder"), 1);
  assert.equal(order(t).status, "in_production");
});

test("checkout retry: the same key carries the same parameters; past the retry window a new attempt opens", async () => {
  const t = await paidOrder({ deliver: false });
  const resume = () => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/checkout`, { cookie: t.cookie }));
  const attempts = () => t.db.q("SELECT attempt_no n, status s FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no", t.orderId).map((x) => `${x.n}:${x.s}`);
  t.db.raw.prepare("UPDATE checkout_attempts SET status = 'expired'").run();
  // The create is lost, and the buyer tries again a little later.
  pay.script.createCheckoutSession = () => { throw new W.PaymentError("timeout"); };
  assert.equal((await resume()).status, 502);
  delete pay.script.createCheckoutSession;
  const RealDate = Date.now;
  try {
    Date.now = () => RealDate() + 90_000;
    const r = await resume();
    assert.equal(r.status, 200, r.text);
  } finally {
    Date.now = RealDate;
  }
  const [lost, retry] = pay.calls.filter((c) => c.op === "createCheckoutSession").slice(-2).map((c) => c.input);
  assert.deepEqual(retry, lost);
  assert.deepEqual(attempts(), ["1:expired", "2:open"]);
  // Much later the provider refuses the old expiry, so it holds no session.
  t.db.raw.prepare("UPDATE checkout_attempts SET status = 'creating', session_id = NULL, created_at = created_at - 1200 WHERE attempt_no = 2").run();
  pay.script.createCheckoutSession = (i) => { if (i.expiresAt < now() + 1800) throw new W.PaymentError("invalid_request", "expires_at too soon", 400); };
  assert.equal((await resume()).status, 200);
  assert.deepEqual(attempts(), ["1:expired", "2:expired", "3:open"]);
});

test("an unpaid order past its time to pay is closed, and no longer blocks a new order for the same proof", async () => {
  const t = await paidOrder({ deliver: false });
  const s = pay.sessions.get(t.sid);
  Object.assign(s, { status: "open", paymentStatus: "unpaid", paymentIntentId: null });
  t.db.raw.prepare("UPDATE orders SET created_at = created_at - 90000").run();
  t.db.raw.prepare("UPDATE checkout_attempts SET created_at = created_at - 90000").run();
  await quiet(() => W.runSweeper(t.env));
  assert.equal(order(t).status, "awaiting_payment", "the provider still holds an open session");
  s.status = "expired";
  await quiet(() => W.runSweeper(t.env));
  assert.equal(order(t).status, "cancelled");
  const q = await quiet(() => t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { proof_id: t.proof.proofId, ship_to: JSON.parse(t.db.q("SELECT ship_to_json j FROM order_snapshots")[0].j) } }));
  const o = await quiet(() => t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "again-0123456789abcdef" } }));
  assert.equal(o.status, 201, o.text);
  // A payment that turns up for the closed order is refunded.
  Object.assign(s, { status: "complete", paymentStatus: "paid", paymentIntentId: "pi_late" });
  await event(t, "checkout.session.completed", t.sid);
  assert.deepEqual([order(t).status, refunds(t)[0].reason], ["refund_pending", "unfulfillable"]);
});
