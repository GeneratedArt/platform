// REL-410 (#61): refund ledger, provider idempotency, sum limit, events
// applied after re-fetch in any order, failed refunds and retries.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver, providerEvent } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay;
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});

const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const rows = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at, id", t.orderId);
const transitionsTo = (t, s) => t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND to_status = ?", t.orderId, s)[0].n;
const errCode = (code) => (e) => e instanceof W.RefundError && e.code === code;

async function cancelled(t) {
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "cancel_requested", { kind: "customer" }), "moved");
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "cancelled", { kind: "system" }), "moved");
}

test("executeRefund sends refund:{row id}; a lost response then a retry leave one provider refund", async () => {
  const t = await paidOrder();
  pay.dropRefundResponses = 1;
  let row;
  await captureLogs(async () => { row = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }); });
  assert.equal(row.state, "created", "outcome unknown: row stays created");
  assert.equal(pay.refunds.size, 1, "the provider did act");
  const call = pay.calls.find((c) => c.op === "createRefund").input;
  assert.equal(call.idempotencyKey, `refund:${row.id}`);
  assert.deepEqual(call.metadata, { order_id: t.orderId, refund_id: row.id });
  assert.equal(await W.executeRefund(t.env, t.db, row.id), "pending");
  assert.equal(pay.refunds.size, 1);
  const after = rows(t)[0];
  assert.equal(after.state, "pending");
  assert.equal(after.provider_refund_id, [...pay.refunds.keys()][0]);
  assert.equal(await W.executeRefund(t.env, t.db, row.id), "skipped");
});

test("after 24 h a created row is matched at the provider by metadata before any create", async () => {
  const t = await paidOrder();
  pay.dropRefundResponses = 1;
  let row;
  await captureLogs(async () => { row = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }); });
  t.db.raw.prepare("UPDATE refunds SET created_at = created_at - 2 * 86400 WHERE id = ?").run(row.id);
  const creates = pay.count("createRefund");
  const lists = pay.count("listRefunds"); // the first try asked too
  assert.equal(await W.executeRefund(t.env, t.db, row.id), "pending");
  assert.equal(pay.count("createRefund"), creates, "no second create");
  assert.equal(pay.count("listRefunds"), lists + 1);
  assert.equal(pay.refunds.size, 1);
});

test("partial refunds up to captured; one more minor unit is refused before any provider call; failed rows do not count", async () => {
  const t = await paidOrder();
  const cap = order(t).captured_minor;
  assert.ok(cap > 10);
  const a = Math.floor(cap * 0.6);
  const r1 = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: a, reason: "ops", requestedBy: "ops:test" });
  await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap - a, reason: "ops", requestedBy: "ops:test" });
  const calls = pay.count("createRefund");
  await assert.rejects(W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 1, reason: "ops", requestedBy: "ops:test" }), errCode("refund_exceeds_captured"));
  assert.equal(pay.count("createRefund"), calls);
  // The trigger holds even for a direct insert.
  assert.throws(() => t.db.raw.prepare("INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at) VALUES ('rf_x', ?, ?, ?, 1, 'EUR', 'ops', 'created', 'refund:rf_x', 'ops', 1, 1)").run(t.orderId, order(t).payment_intent_id, cap), /refund_exceeds_captured/);
  // A failed refund frees its amount.
  await captureLogs(async () => {
    pay.setRefund(r1.provider_refund_id, "failed", "expired_or_canceled_card");
    await deliver(t, "refund.failed", r1.provider_refund_id);
  });
  assert.equal(rows(t).find((r) => r.id === r1.id).state, "failed");
  const r3 = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: a, reason: "ops", requestedBy: "ops:test" });
  assert.equal(r3.state, "pending");
  await assert.rejects(W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 1, reason: "ops", requestedBy: "ops:test" }), errCode("refund_exceeds_captured"));
  // Partial refunds change rows only.
  assert.equal(order(t).status, "paid");
});

test("full refund on a cancelled order: pending -> succeeded events give refunded; any order, three times each, one transition", async () => {
  for (const reverse of [false, true]) {
    const t = await paidOrder();
    await cancelled(t);
    const r = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "cancelled", requestedBy: "system", dedupeKey: `cancel:${t.orderId}` });
    assert.equal(order(t).status, "refund_pending");
    const pending = providerEvent("refund.updated", r.provider_refund_id);
    const succeeded = providerEvent("charge.refund.updated", r.provider_refund_id);
    pay.setRefund(r.provider_refund_id, reverse ? "succeeded" : "pending");
    const order1 = reverse ? [succeeded, pending] : [pending];
    for (const e of order1) for (let i = 0; i < 3; i++) await deliver(t, e);
    pay.setRefund(r.provider_refund_id, "succeeded");
    for (const e of reverse ? [pending, succeeded] : [succeeded]) for (let i = 0; i < 3; i++) await deliver(t, e);
    assert.equal(rows(t)[0].state, "succeeded");
    assert.equal(order(t).status, "refunded");
    assert.equal(order(t).refunded_minor, order(t).captured_minor);
    assert.equal(transitionsTo(t, "refunded"), 1);
    assert.equal(transitionsTo(t, "refund_pending"), 1);
    const g = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null });
    assert.deepEqual(g.json.order.refunds.map((x) => x.state), ["done"]);
    assert.equal(g.json.order.under_review, false);
    // The same dedupe key returns the same row, no second refund.
    const again = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "cancelled", requestedBy: "system", dedupeKey: `cancel:${t.orderId}` });
    assert.equal(again.id, r.id);
    assert.equal([...pay.refunds.values()].filter((x) => x.paymentIntentId === order(t).payment_intent_id).length, 1);
  }
});

test("failed refund event: row failed, order refund_failed, alert; an operator retry is a new row with a new key", async () => {
  const t = await paidOrder();
  await cancelled(t);
  const r = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "cancelled", requestedBy: "system" });
  pay.setRefund(r.provider_refund_id, "failed", "lost_or_stolen_card");
  const { lines } = await captureLogs(() => deliver(t, "refund.failed", r.provider_refund_id));
  assert.equal(rows(t)[0].state, "failed");
  assert.equal(rows(t)[0].failure_code, "lost_or_stolen_card");
  assert.equal(order(t).status, "refund_failed");
  assert.ok(lines.some((l) => l.includes("alert_refund_failed")));
  assert.ok(lines.some((l) => l.includes("alert_order_refund_failed")));
  const g = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null });
  assert.deepEqual(g.json.order.refunds.map((x) => x.state), ["failed"]);
  assert.ok(!g.text.includes("lost_or_stolen_card"), "no reason code exposed");
  assert.ok(!g.text.includes(r.provider_refund_id), "no provider id exposed");
  const before = { ...rows(t)[0] };
  const retry = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "ops", requestedBy: "ops:test" });
  assert.notEqual(retry.id, r.id);
  assert.equal(retry.idempotency_key, `refund:${retry.id}`);
  assert.deepEqual(rows(t).find((x) => x.id === r.id), before, "failed row unchanged");
  assert.equal(order(t).status, "refund_pending");
  pay.setRefund(retry.provider_refund_id, "succeeded");
  await deliver(t, "refund.updated", retry.provider_refund_id);
  assert.equal(order(t).status, "refunded");
});

test("charge.refunded lists the payment's refunds; a dashboard refund is recorded, an over-limit one is a ledger mismatch", async () => {
  const t = await paidOrder();
  const pi = order(t).payment_intent_id;
  const d = pay.dashboardRefund(pi, 50);
  await captureLogs(() => deliver(t, "charge.refunded", "ch_1", { payment_intent: pi }));
  const row = rows(t).find((r) => r.provider_refund_id === d.id);
  assert.equal(row.requested_by, "provider_dashboard");
  assert.equal(row.state, "succeeded");
  assert.equal(order(t).refunded_minor, 50);
  // Re-delivery does not duplicate it.
  await captureLogs(() => deliver(t, "charge.refunded", "ch_1", { payment_intent: pi }));
  assert.equal(rows(t).length, 1);
  const big = pay.dashboardRefund(pi, order(t).captured_minor);
  const { lines } = await captureLogs(() => deliver(t, "refund.created", big.id));
  assert.equal(rows(t).length, 1);
  assert.ok(lines.some((l) => l.includes("alert_refund_ledger_mismatch")));
  const note = t.db.q("SELECT detail_json FROM order_events WHERE order_id = ? AND kind = 'note'", t.orderId);
  assert.ok(note.some((n) => n.detail_json.includes("refund_ledger_mismatch")));
});

test("REFUNDS_ENABLED=0: the row stays created and no provider call is made", async () => {
  const t = await paidOrder({ env: { REFUNDS_ENABLED: "0" } });
  let r;
  const { lines } = await captureLogs(async () => { r = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }); });
  assert.equal(r.state, "created");
  assert.equal(pay.count("createRefund"), 0);
  assert.ok(lines.some((l) => l.includes("alert_refund_deferred")));
});

test("refusals before any provider call: nothing captured, bad amount, unknown order", async () => {
  const t = await paidOrder();
  await assert.rejects(W.requestRefund(t.env, { orderId: "ord_" + "0".repeat(32), amountMinor: 1, reason: "ops", requestedBy: "x" }), errCode("order_not_found"));
  await assert.rejects(W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 0, reason: "ops", requestedBy: "x" }), errCode("invalid_amount"));
  t.db.raw.prepare("UPDATE orders SET captured_minor = 0 WHERE id = ?").run(t.orderId);
  await assert.rejects(W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 1, reason: "ops", requestedBy: "x" }), errCode("nothing_captured"));
  assert.equal(pay.count("createRefund"), 0);
});

test("logs for refunds carry ids and codes only", async () => {
  let t;
  const { lines } = await captureLogs(async () => {
    t = await paidOrder();
    await cancelled(t);
    const r = await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: order(t).captured_minor, reason: "cancelled", requestedBy: "system" });
    pay.setRefund(r.provider_refund_id, "failed", "declined");
    await deliver(t, "refund.failed", r.provider_refund_id);
  });
  const all = lines.join("\n");
  const ship = JSON.parse(t.snap.ship_to_json);
  for (const leak of [t.email, ship.line1, ship.postal_code, "Stripe-Signature"]) assert.ok(!all.includes(leak), leak);
});
