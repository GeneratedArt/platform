// CI coverage for three failure classes, with synthetic services only (the
// mock supplier and fake payments) and no timers:
//   1. concurrent cancellation from every source on one order (#66);
//   2. the refund cap under parallel partial refunds (#61);
//   3. recoverable provider outages: supplier submit, supplier cancel and
//      payment refund each fail for a while and then recover (#62, #64, #66).
// Every case asserts the money and the supplier side: never more than the
// captured amount refunded, never two supplier orders for one job, and
// never a refund while a supplier order is live.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const holdUntil = (t) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at, id", t.orderId);
const liveSupplierOrders = (t) => [...sup.orders.values()].filter((o) => o.reference === t.jobId && !o.cancelled);
const providerRefunds = (t) => [...pay.refunds.values()].filter((r) => r.paymentIntentId === order(t).payment_intent_id);
const sumOk = (xs) => xs.filter((r) => r.state !== "failed" && r.status !== "failed").reduce((s, r) => s + (r.amount_minor ?? r.amountMinor), 0);

function invariants(t, label) {
  const cap = order(t).captured_minor;
  assert.ok(sumOk(refunds(t)) <= cap, `${label}: D1 refunds ${sumOk(refunds(t))} > captured ${cap}`);
  assert.ok(sumOk(providerRefunds(t)) <= cap, `${label}: provider refunds over captured`);
  assert.ok([...sup.orders.values()].filter((o) => o.reference === t.jobId).length <= 1, `${label}: two supplier orders`);
  assert.ok(!(refunds(t).length > 0 && liveSupplierOrders(t).length > 0), `${label}: refund with a live supplier order`);
}

// ── 1. concurrent cancellation ───────────────────────────────────────────

test("cancel from customer, ops and the sweeper at once (10 rounds, varied interleaving): one cancellation, one full refund", async () => {
  for (let i = 0; i < 10; i++) {
    const t = await paidOrder({ env: ENV });
    const y = (n) => new Promise((r) => { let k = n; const go = () => (k-- > 0 ? setImmediate(go) : r()); go(); });
    await quiet(() =>
      Promise.all([
        y(i % 3).then(() => W.requestCancel(t.env, t.orderId, "customer", `cx-cust-${i}-0123456789abcdef`)),
        y((i + 1) % 3).then(() => W.requestCancel(t.env, t.orderId, "ops", `cx-ops-${i}-0123456789abcdef`)),
        y((i + 2) % 3).then(() => W.requestCancel(t.env, t.orderId, "customer", `cx-cust-${i}-0123456789abcdef`)), // a double click
        y(i % 2).then(() => W.settleOpenCancellations(t.env)),
      ]),
    );
    await quiet(() => W.settleOpenCancellations(t.env));
    const cx = t.db.q("SELECT * FROM order_cancellations WHERE order_id = ?", t.orderId);
    assert.equal(cx.length, 1, `round ${i}: ${cx.length} cancellations`);
    assert.equal(refunds(t).length, 1, `round ${i}`);
    assert.equal(refunds(t)[0].amount_minor, order(t).captured_minor);
    assert.equal(providerRefunds(t).length, 1);
    invariants(t, `round ${i}`);
  }
});

// ── 2. refund cap under concurrency ──────────────────────────────────────

test("8 parallel partial refunds of 30% each: at most 3 succeed, the rest are refused before any provider call", async () => {
  const t = await paidOrder({ env: ENV });
  const cap = order(t).captured_minor;
  const part = Math.floor(cap * 0.3);
  const res = await quiet(() =>
    Promise.allSettled(Array.from({ length: 8 }, (_, i) => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: part, reason: "ops", requestedBy: `ops:test-${i}` }))),
  );
  const ok = res.filter((r) => r.status === "fulfilled");
  const refused = res.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 3, `${ok.length} accepted`);
  for (const r of refused) assert.equal(r.reason.code, "refund_exceeds_captured", String(r.reason));
  assert.equal(pay.count("createRefund"), ok.length);
  invariants(t, "parallel partials");
});

test("parallel full refunds with distinct keys and one shared key: one refund row, one provider refund", async () => {
  const t = await paidOrder({ env: ENV });
  const cap = order(t).captured_minor;
  await quiet(() =>
    Promise.allSettled([
      ...Array.from({ length: 4 }, () => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap, reason: "ops", requestedBy: "ops:a", dedupeKey: `shared:${t.orderId}` })),
      ...Array.from({ length: 4 }, (_, i) => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap, reason: "ops", requestedBy: `ops:${i}` })),
    ]),
  );
  assert.equal(refunds(t).filter((r) => r.state !== "failed").length, 1);
  assert.equal(providerRefunds(t).length, 1);
  invariants(t, "parallel full");
});

// ── 3. recoverable provider outages ──────────────────────────────────────

test("supplier outage at submit: 3 ticks of 503 and one lost response, then recovery → exactly one supplier order", async () => {
  const t = await paidOrder({ env: ENV });
  let calls = 0;
  const real = sup.createOrder.bind(sup);
  sup.createOrder = async (...args) => {
    calls++;
    if (calls <= 3) throw new W.SupplierError("unavailable", "synthetic 503", 503);
    if (calls === 4) {
      await real(...args); // created at the supplier, but the response is lost
      throw new W.SupplierError("timeout", "response lost");
    }
    return real(...args);
  };
  let at = holdUntil(t) + 1;
  let last;
  for (let i = 0; i < 12; i++) {
    last = await quiet(() => W.tick(t.env, P(t), at)).catch((e) => ({ error: e.code ?? String(e) }));
    if (last?.waiting === "supplier") break;
    at += 600;
  }
  assert.equal(t.db.q("SELECT state FROM production_jobs WHERE id = ?", t.jobId)[0].state, "submitted", JSON.stringify(last));
  assert.equal([...sup.orders.values()].filter((o) => o.reference === t.jobId).length, 1);
  assert.equal(refunds(t).length, 0);
  invariants(t, "submit outage");
});

test("supplier outage at cancel: the cancel stays pending while the supplier is down, then settles once; one refund only after the supplier confirms", async () => {
  const t = await paidOrder({ env: ENV });
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  assert.equal(liveSupplierOrders(t).length, 1);
  let down = true;
  const realCancel = sup.cancelOrder.bind(sup);
  sup.cancelOrder = async (...args) => {
    if (down) throw new W.SupplierError("unavailable", "synthetic 503", 503);
    return realCancel(...args);
  };
  await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "cx-outage-0123456789abcdef"));
  for (let i = 0; i < 3; i++) await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(refunds(t).length, 0, "no refund while the supplier order may still be live");
  assert.ok(["requested", "supplier_cancel_pending"].includes(t.db.q("SELECT state FROM order_cancellations WHERE order_id = ?", t.orderId)[0].state));
  invariants(t, "cancel outage, down");
  down = false;
  for (let i = 0; i < 3; i++) await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(liveSupplierOrders(t).length, 0);
  assert.equal(refunds(t).length, 1);
  assert.equal(providerRefunds(t).length, 1);
  invariants(t, "cancel outage, recovered");
});

test("payment outage at refund: createRefund times out twice (one after creating), then the sweeper retries under the same key → one provider refund", async () => {
  const t = await paidOrder({ env: ENV });
  let calls = 0;
  const realRefund = pay.createRefund.bind(pay);
  pay.createRefund = async (...args) => {
    calls++;
    if (calls === 1) throw new W.PaymentError("unavailable", "synthetic 503");
    if (calls === 2) {
      await realRefund(...args); // created at the provider, response lost
      throw new W.PaymentError("timeout", "response lost");
    }
    return realRefund(...args);
  };
  const row = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 200, reason: "ops", requestedBy: "ops:test" })).catch((e) => e);
  const id = row.id ?? refunds(t)[0].id;
  assert.equal(t.db.q("SELECT state FROM refunds WHERE id = ?", id)[0].state, "created");
  const now = Math.floor(Date.now() / 1000);
  for (let i = 1; i <= 4; i++) await quiet(() => W.runSweeper(t.env, { now: now + i * 3600 }));
  const [r] = refunds(t);
  assert.ok(["pending", "succeeded"].includes(r.state), r.state);
  assert.equal(providerRefunds(t).length, 1, "the lost-response refund was found, not created again");
  invariants(t, "refund outage");
});
