// REL-410 (#61): a second payment for an order whose first payment is
// disputed; `order_issue` datapoints for failed refunds and disputes.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay;
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
  W.mockDatapoints.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at, id", t.orderId);
const held = (t) => t.db.q("SELECT * FROM order_events WHERE order_id = ? AND json_extract(detail_json, '$.code') = 'surplus_held'", t.orderId);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const sweep = (t) => quiet(() => W.runSweeper(t.env));
const issues = () => W.mockDatapoints.filter((d) => JSON.stringify(d).includes("order_issue"));

/** A second payment page of the same order, completed at the provider. */
async function secondPaid(t) {
  const s = await pay.createCheckoutSession({ idempotencyKey: `checkout:${t.orderId}:2`, orderId: t.orderId, attemptNo: 2, unitAmountMinor: t.snap.item_minor, shippingAmountMinor: t.snap.shipping_minor, currency: t.snap.currency, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  t.db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, session_id, idempotency_key, status, created_at) VALUES (?, ?, 2, 'fake', ?, ?, 'expired', ?)")
    .run(`att_${t.orderId.slice(4)}`, t.orderId, s.id, `checkout:${t.orderId}:2`, Math.floor(Date.now() / 1000));
  return { sid: s.id, pi: pay.complete(s.id).paymentIntentId };
}
async function disputed() {
  const t = await quiet(() => paidOrder({ env: ENV }));
  const d = pay.dispute(t.db.q("SELECT payment_intent_id p FROM orders WHERE id = ?", t.orderId)[0].p, { amountMinor: t.snap.total_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  return { t, d };
}

test("second payment during an open dispute: webhook 200, held once, no refund while open; the sweeper refunds it once after the dispute closes", async () => {
  const { t, d } = await disputed();
  const { sid, pi } = await secondPaid(t);
  for (let i = 0; i < 3; i++) await quiet(() => deliver(t, "checkout.session.completed", sid)); // throws unless 200
  assert.equal(held(t).length, 1);
  assert.equal(held(t)[0].actor_ref, pi);
  assert.equal(refunds(t).length, 0);
  assert.equal(pay.count("createRefund"), 0);
  await sweep(t);
  assert.equal(refunds(t).length, 0, "still disputed: nothing refunded");
  pay.setDispute(d.id, "won");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  const r = await sweep(t);
  assert.equal(r.unclaimed.repaired, 1);
  await sweep(t);
  assert.deepEqual(refunds(t).map((x) => [x.payment_intent_id, x.amount_minor]), [[pi, t.snap.total_minor]]);
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(pay.calls.find((c) => c.op === "createRefund").input.paymentIntentId, pi, "the second payment, not the disputed one");
});

test("a surplus refund still waiting when a dispute opens on the first payment is kept, deferred, and sent after it closes", async () => {
  const t = await quiet(() => paidOrder({ env: { ...ENV, REFUNDS_ENABLED: "0" } }));
  const { sid, pi } = await secondPaid(t);
  await quiet(() => deliver(t, "checkout.session.completed", sid));
  const [row] = refunds(t);
  assert.equal(row.state, "created");
  t.env.REFUNDS_ENABLED = "1";
  const d = pay.dispute(t.db.q("SELECT payment_intent_id p FROM orders WHERE id = ?", t.orderId)[0].p, { amountMinor: t.snap.total_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  assert.equal(refunds(t)[0].state, "created", "another payment's refund is not cancelled");
  assert.equal(await quiet(() => W.executeRefund(t.env, t.db, row.id)), "deferred");
  assert.equal(pay.count("createRefund"), 0);
  pay.setDispute(d.id, "won");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  assert.equal(await quiet(() => W.executeRefund(t.env, t.db, row.id)), "pending");
  assert.equal(pay.calls.find((c) => c.op === "createRefund").input.paymentIntentId, pi);
});

test("analytics: one order_issue dispute and one refund_failed, type only; replays add none", async () => {
  const { t, d } = await disputed();
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  assert.equal(issues().length, 1);
  assert.match(JSON.stringify(issues()[0]), /"dispute"/);
  W.mockDatapoints.length = 0;
  const u = await quiet(() => paidOrder({ env: ENV }));
  const r = await quiet(() => W.requestRefund(u.env, { orderId: u.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  pay.setRefund(r.provider_refund_id, "failed", "declined");
  await quiet(() => deliver(u, "refund.failed", r.provider_refund_id));
  await quiet(() => deliver(u, "refund.failed", r.provider_refund_id));
  assert.equal(issues().length, 1);
  assert.match(JSON.stringify(issues()[0]), /"refund_failed"/);
  for (const id of [u.orderId, r.id, r.provider_refund_id, "declined", u.email]) assert.ok(!JSON.stringify(W.mockDatapoints).includes(id), id);
});
