// REL-406 (#66), REL-410 (#61): a cancellation cut off between the supplier's
// yes and our refund, the request limit, and the alert when a dispute closes.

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
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const one = (t, sql) => t.db.q(sql, t.orderId)[0];
const cancel = (t, key) => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": key }, body: { reason_code: "changed_mind" } }));

test("the Worker stops after the cancel is confirmed and before the refund row: the next settle makes one refund", async () => {
  const t = await paidOrder();
  t.db.raw.exec("CREATE TRIGGER crash_before_refund BEFORE INSERT ON refunds BEGIN SELECT RAISE(ABORT, 'synthetic crash'); END");
  await cancel(t, "crash-0123456789abcdef").catch(() => {});
  assert.equal(one(t, "SELECT state s FROM order_cancellations WHERE order_id = ?").s, "confirmed");
  assert.equal(one(t, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?").n, 0);
  t.db.raw.exec("DROP TRIGGER crash_before_refund");
  for (let i = 0; i < 3; i++) await quiet(() => W.settleOpenCancellations(t.env));
  const r = t.db.q("SELECT amount_minor, state FROM refunds WHERE order_id = ?", t.orderId);
  assert.equal(r.length, 1);
  assert.equal(r[0].amount_minor, one(t, "SELECT captured_minor n FROM orders WHERE id = ?").n);
  assert.equal(pay.count("createRefund"), 1);
});

test("the 11th cancel request in a minute is 429 and changes nothing", async () => {
  const t = await paidOrder();
  for (let i = 0; i < 10; i++) {
    assert.equal((await cancel(t, "short")).status, 400); // refused, but counted
  }
  const r = await cancel(t, "limit-11-0123456789abcdef");
  assert.equal(r.status, 429);
  assert.equal(r.json.error, "rate_limited");
  assert.equal(one(t, "SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?").n, 0);
});

for (const outcome of ["won", "lost"]) {
  test(`a dispute that closes as ${outcome} raises one dispute_closed alert with the outcome; a second delivery adds none`, async () => {
    const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
    const o = one(t, "SELECT payment_intent_id p, captured_minor c FROM orders WHERE id = ?");
    const d = pay.dispute(o.p, { amountMinor: o.c });
    await quiet(() => deliver(t, "charge.dispute.created", d.id));
    pay.setDispute(d.id, outcome);
    const logs = await captureLogs(async () => {
      await deliver(t, "charge.dispute.closed", d.id);
      await deliver(t, "charge.dispute.closed", d.id);
    });
    const closed = JSON.stringify(logs).split("dispute_closed").length - 1;
    assert.equal(closed, 1, `dispute_closed logged ${closed} times`);
    assert.ok(JSON.stringify(logs).includes(outcome));
  });
}
