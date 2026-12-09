// Worklist 6 (#57 #58 #59 #60 #61): one purchase traced end to end through the
// real routes, with the mock supplier and fake payments only:
//   immutable quote -> checkout attempt -> verified payment -> refunds.
// Each stage is covered on its own elsewhere (quotes, orders.create,
// checkout.attempts, webhook.payments, refunds, disputes); this file asserts
// what joins them: the same money and ids carried from the quote to the
// refund cap, the quote spent once, and the cap resting on what was captured,
// not on anything that can change after payment.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, signWebhook } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay;
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const one = (t, sql, ...a) => t.db.q(sql, ...a)[0];
const errCode = (code) => (e) => e?.code === code || new RegExp(code).test(String(e?.message ?? e));

test("trace: the quote's money and ids are the order's, the attempt's and the capture's, and the quote is spent once", async () => {
  const t = await quiet(() => paidOrder());
  const order = one(t, "SELECT * FROM orders WHERE id = ?", t.orderId);
  const quote = one(t, "SELECT * FROM quotes WHERE id = ?", order.quote_id);
  const snap = one(t, "SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId);
  const attempts = t.db.q("SELECT * FROM checkout_attempts WHERE order_id = ?", t.orderId);

  // Quote -> order: redeemed once, by this order, and the snapshot copies it.
  assert.equal(quote.state, "redeemed");
  assert.equal(quote.redeemed_order_id, t.orderId);
  for (const k of ["currency", "item_minor", "shipping_minor", "total_minor", "variant_id", "supplier_sku", "region", "tax_behavior"]) {
    assert.equal(snap[k], quote[k], `snapshot.${k} is the quote's`);
  }
  assert.equal(order.total_minor, quote.total_minor);
  assert.equal(order.currency, quote.currency);

  // Order -> attempt -> verified payment: one attempt, paid, its capture equal to the quoted total.
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].attempt_no, 1);
  assert.equal(attempts[0].idempotency_key, `checkout:${t.orderId}:1`);
  assert.equal(order.status === "awaiting_payment", false, "the signed webhook claimed the order");
  assert.ok(order.paid_at > 0 && order.payment_intent_id, "paid, with the provider's payment");
  assert.equal(order.captured_minor, quote.total_minor, "captured what the quote priced");

  // The quote is single use: another order from it is refused and nothing is written.
  const before = one(t, "SELECT COUNT(*) n FROM orders").n;
  const again = await t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: quote.id }, headers: { "Idempotency-Key": "trace-second-0123456789abcdef" } });
  // The same buyer re-sending a spent quote gets the order it already made (no new order, no new attempt).
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.order.id, t.orderId);
  assert.equal(again.json.checkout, null);
  assert.equal(one(t, "SELECT COUNT(*) n FROM orders").n, before);
  assert.equal(one(t, "SELECT COUNT(*) n FROM checkout_attempts WHERE order_id = ?", t.orderId).n, 1);

  // After the claim the snapshot is sealed.
  assert.throws(() => t.db.raw.prepare("UPDATE order_snapshots SET total_minor = total_minor + 1 WHERE order_id = ?").run(t.orderId));
});

test("trace: a forged or replayed payment event changes nothing after the claim", async () => {
  const t = await quiet(() => paidOrder());
  const at = (sql) => JSON.stringify(t.db.q(sql, t.orderId));
  const state = () => [at("SELECT status, captured_minor, paid_at FROM orders WHERE id = ?"), at("SELECT COUNT(*) n FROM production_jobs WHERE order_id = ?"), at("SELECT COUNT(*) n FROM checkout_attempts WHERE order_id = ?")];
  const s0 = state();
  const evt = JSON.stringify({ id: "evt_trace_forged", type: "checkout.session.completed", livemode: false, data: { object: { id: t.sid } } });
  const forged = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt, "whsec_not_ours_0123456789") } }));
  assert.equal(forged.status >= 400, true, "a wrong signature is refused");
  const replay = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  assert.equal(replay.status, 200);
  assert.deepEqual(state(), s0, "no second claim, job or attempt");
});

test("trace: partial refunds rest on the capture, not on a quote or catalogue that changes after payment", async () => {
  const t = await quiet(() => paidOrder());
  const order = one(t, "SELECT * FROM orders WHERE id = ?", t.orderId);
  const cap = order.captured_minor;
  // A later edit to the (already redeemed) quote must not move the cap.
  t.db.raw.prepare("UPDATE quotes SET item_minor = item_minor * 10, shipping_minor = shipping_minor * 10, total_minor = total_minor * 10 WHERE id = ?").run(order.quote_id);
  const a = Math.floor(cap * 0.4);
  const r1 = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: a, reason: "ops", requestedBy: "ops:trace" }));
  const r2 = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap - a, reason: "ops", requestedBy: "ops:trace" }));
  await assert.rejects(quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 1, reason: "ops", requestedBy: "ops:trace" })), errCode("refund_exceeds_captured"));
  for (const r of [r1, r2]) {
    assert.equal(r.idempotency_key, `refund:${r.id}`);
    assert.equal(r.payment_intent_id, order.payment_intent_id);
    assert.equal(r.payment_captured_minor, cap);
  }
  const rows = t.db.q("SELECT amount_minor FROM refunds WHERE order_id = ? AND state IN ('created','pending','succeeded')", t.orderId);
  assert.equal(rows.reduce((s, r) => s + r.amount_minor, 0), cap, "refunded exactly the capture, never the edited quote");
});

test("trace: a dispute opened after a partial refund refuses the rest before any provider call", async () => {
  const t = await quiet(() => paidOrder());
  const order = one(t, "SELECT * FROM orders WHERE id = ?", t.orderId);
  const part = Math.floor(order.captured_minor / 3);
  await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: part, reason: "ops", requestedBy: "ops:trace" }));
  const d = pay.dispute(order.payment_intent_id, { amountMinor: order.captured_minor - part });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  const calls = pay.count("createRefund");
  await assert.rejects(quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 1, reason: "ops", requestedBy: "ops:trace" })), errCode("dispute_open"));
  assert.equal(pay.count("createRefund"), calls, "no provider call while disputed");
  assert.equal(one(t, "SELECT COUNT(*) n FROM disputes WHERE order_id = ? AND closed_at IS NULL", t.orderId).n, 1);
});
