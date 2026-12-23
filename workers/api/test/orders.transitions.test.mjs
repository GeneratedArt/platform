// Order transitions of the Slice A matrix (REL-608a #69) that no other test
// drove through its real trigger. Each test uses the route, signed webhook or
// supplier observation that causes the move, then reads the order_events rows,
// so docs/release/slice-a-matrix.md can name this file. Mock supplier, fake
// payments, synthetic data.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});

const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.orderId);
const holdUntil = (t) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const edges = (t) => t.db.q("SELECT from_status f, to_status t FROM order_events WHERE order_id = ? AND kind = 'status_changed' AND from_status IS NOT NULL ORDER BY seq", t.orderId).map((e) => `${e.f} > ${e.t}`);
const drove = (t, ...want) => assert.deepEqual(edges(t).slice(-want.length), want);
let k = 0;
const cancel = (t) =>
  quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": `tr-${++k}-0123456789abcdef` }, body: { reason_code: "changed_mind" } }));
const tick = (t, at) => quiet(() => W.tick(t.env, P(t), at));

// ── reaching each state through its own trigger ─────────────────────────────
const unanswered = () => { throw new W.SupplierError("unavailable", "timeout"); };
const reach = {
  paid: () => quiet(() => paidOrder()),
  in_hold: async () => {
    const t = await quiet(() => paidOrder());
    await tick(t, Math.floor(Date.now() / 1000));
    return t;
  },
  submitting: async () => {
    const t = await reach.in_hold();
    sup.script.createOrder = unanswered; // the create outcome is unknown
    await tick(t, holdUntil(t) + 1).catch(() => {});
    delete sup.script.createOrder;
    return t;
  },
  in_production: async () => {
    const t = await reach.in_hold();
    await tick(t, holdUntil(t) + 1);
    return t;
  },
  shipped: async () => {
    const t = await reach.in_production();
    sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_tr" });
    await tick(t, holdUntil(t) + 60);
    return t;
  },
  delivered: async () => {
    const t = await reach.shipped();
    sup.advance(job(t).supplier_order_id, "delivered");
    await tick(t, holdUntil(t) + 120);
    return t;
  },
  needs_attention: async () => {
    const t = await reach.in_production();
    sup.flag(job(t).supplier_order_id, { has_issue: true });
    await tick(t, holdUntil(t) + 60);
    return t;
  },
  cancel_requested: async () => {
    const t = await reach.in_production();
    sup.script.cancelOrder = unanswered;
    assert.equal((await cancel(t)).status, 202);
    delete sup.script.cancelOrder;
    return t;
  },
  refund_pending: async () => {
    const t = await reach.in_hold();
    assert.equal((await cancel(t)).status, 200);
    return t;
  },
  refunded: async () => {
    const t = await reach.refund_pending();
    const id = refunds(t)[0].provider_refund_id;
    pay.setRefund(id, "succeeded");
    await quiet(() => deliver(t, "refund.updated", id));
    return t;
  },
  refund_failed: async () => {
    const t = await reach.refund_pending();
    const id = refunds(t)[0].provider_refund_id;
    pay.setRefund(id, "failed", "lost_or_stolen_card");
    await quiet(() => deliver(t, "refund.failed", id));
    return t;
  },
};

async function dispute(t) {
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  return d;
}
async function won(t, d) {
  pay.setDispute(d.id, "won");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
}

// ── disputes ────────────────────────────────────────────────────────────────
// `cancelled` and `paid_unfulfillable` are left out: with money captured both
// move on to refund_pending inside the call that wrote them.
const AFTER_WON = {
  paid: "needs_attention",
  in_hold: "needs_attention",
  submitting: "needs_attention",
  in_production: "in_production",
  shipped: "shipped",
  delivered: "delivered",
  needs_attention: "needs_attention",
  cancel_requested: "needs_attention",
  refund_pending: "needs_attention",
  refunded: "refunded",
  refund_failed: "needs_attention",
};
for (const [from, to] of Object.entries(AFTER_WON)) {
  test(`signed dispute on a ${from} order: disputed, then won goes to ${to}`, async () => {
    const t = await reach[from]();
    assert.equal(order(t).status, from);
    const sent = pay.refunds.size;
    const d = await dispute(t);
    assert.equal(order(t).resume_status, from);
    await won(t, d);
    // A refund that is already at the provider still stands: the order goes
    // back to waiting for it, and no second one is sent.
    const on = from === "refund_pending" ? ["needs_attention > refund_pending"] : [];
    drove(t, `${from} > disputed`, `disputed > ${to}`, ...on);
    assert.equal(pay.refunds.size, sent, "no new refund at the provider");
    assert.equal(order(t).dispute_outcome, "won");
  });
}

// ── cancellation ────────────────────────────────────────────────────────────
test("cancel route during the hold: in_hold > cancel_requested > cancelled > refund_pending", async () => {
  const t = await reach.in_hold();
  assert.equal((await cancel(t)).status, 200);
  drove(t, "in_hold > cancel_requested", "cancel_requested > cancelled", "cancelled > refund_pending");
  assert.equal(sup.count("createOrder"), 0);
});

test("the supplier refuses a cancel it had not answered: cancel_requested > in_production, no refund", async () => {
  const t = await reach.cancel_requested();
  sup.advance(job(t).supplier_order_id, "in_production");
  await quiet(() => W.settleOpenCancellations(t.env));
  drove(t, "in_production > cancel_requested", "cancel_requested > in_production");
  assert.equal(refunds(t).length, 0);
  // The order is not stuck there: the next observation moves it on.
  sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_tr" });
  await tick(t, holdUntil(t) + 600);
  drove(t, "in_production > shipped");
});

test("a parcel that left while the cancel was pending: refused as shipped, and the order still reaches shipped", async () => {
  const t = await reach.cancel_requested();
  sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_tr" });
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(t.db.q("SELECT refusal_reason r FROM order_cancellations WHERE order_id = ?", t.orderId)[0].r, "shipped");
  await tick(t, holdUntil(t) + 600);
  drove(t, "cancel_requested > in_production", "in_production > shipped");
  assert.equal(refunds(t).length, 0);
});

test("cancel while the create outcome is unknown: pending, the supplier turns out not to have it, cancelled with one refund and never ordered again", async () => {
  const t = await reach.submitting();
  assert.equal((await cancel(t)).status, 202);
  await tick(t, holdUntil(t) + 600).catch(() => {});
  await quiet(() => W.settleOpenCancellations(t.env));
  await quiet(() => W.settleOpenCancellations(t.env));
  drove(t, "submitting > cancel_requested", "cancel_requested > cancelled", "cancelled > refund_pending");
  assert.equal(refunds(t).length, 1);
  // The other case, where the lost create did arrive, is in orders.refund-safety.test.mjs.
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 1);
  assert.equal(sup.orders.size, 0);
});

test("cancel after a Worker died between saving the supplier order and moving the order: submitting > cancel_requested, one refund", async () => {
  const t = await reach.in_hold();
  const batch = t.db.batch.bind(t.db);
  t.db.batch = async (stmts) => {
    if (stmts.some((s) => /UPDATE orders/.test(s.sql) && s.args.includes("in_production"))) throw new Error("worker killed");
    return batch(stmts);
  };
  await assert.rejects(tick(t, holdUntil(t) + 1), /worker killed/);
  t.db.batch = batch;
  assert.equal(job(t).state, "submitted");
  assert.equal(order(t).status, "submitting");
  sup.script.cancelOrder = unanswered;
  assert.equal((await cancel(t)).status, 202);
  drove(t, "submitting > cancel_requested");
  delete sup.script.cancelOrder;
  await quiet(() => W.settleOpenCancellations(t.env));
  await quiet(() => W.settleOpenCancellations(t.env));
  drove(t, "cancel_requested > cancelled", "cancelled > refund_pending");
  assert.equal(refunds(t).length, 1);
  assert.equal(sup.orders.size, 1);
});

test("the supplier reports a problem while a cancel is pending: cancel_requested > needs_attention, and the cancel still settles once", async () => {
  const t = await reach.cancel_requested();
  const id = job(t).supplier_order_id;
  sup.flag(id, { has_issue: true });
  // The Workflow's polling step; it keeps running while the cancel is open.
  await quiet(() => W.steps.stepRefresh(t.env, P(t)));
  drove(t, "cancel_requested > needs_attention");
  sup.flag(id, { cancelled: true });
  await quiet(() => W.settleOpenCancellations(t.env));
  await quiet(() => W.settleOpenCancellations(t.env));
  drove(t, "needs_attention > cancel_requested", "cancel_requested > cancelled", "cancelled > refund_pending");
  assert.equal(refunds(t).length, 1);
});

test("payment for an unpaid order that was cancelled: cancelled > paid_unfulfillable > refund_pending, one refund, no job", async () => {
  const t = await quiet(() => paidOrder({ deliver: false, complete: { paymentStatus: "unpaid" } }));
  pay.sessions.get(t.sid).status = "open";
  // Deleting the account closes the unpaid order.
  Object.assign(t.env, { ACCOUNT_DELETE_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test" });
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(Math.floor(Date.now() / 1000), t.account);
  const del = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "tr-del-0123456789abcdef" } }));
  assert.ok(del.status < 300, del.text);
  drove(t, "awaiting_payment > cancelled");
  pay.complete(t.sid);
  await quiet(() => deliver(t, "checkout.session.completed", t.sid));
  await quiet(() => deliver(t, "checkout.session.completed", t.sid));
  drove(t, "awaiting_payment > cancelled", "cancelled > paid_unfulfillable", "paid_unfulfillable > refund_pending");
  assert.equal(refunds(t).length, 1);
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM production_jobs WHERE order_id = ?", t.orderId)[0].n, 0);
});

// ── attention ───────────────────────────────────────────────────────────────
for (const stage of ["in_production", "shipped", "delivered"]) {
  test(`the supplier clears a hold and reports ${stage}: needs_attention > in_production, and on to ${stage}`, async () => {
    const t = await reach.needs_attention();
    const id = job(t).supplier_order_id;
    sup.flag(id, { has_issue: false });
    sup.advance(id, stage, stage === "in_production" ? undefined : { id: "shp_tr" });
    await tick(t, holdUntil(t) + 600);
    // Every stage passed is written: production first, whatever was reported.
    drove(t, ...["needs_attention > in_production", "in_production > shipped", "shipped > delivered"].slice(0, 1 + ["in_production", "shipped", "delivered"].indexOf(stage)));
    assert.equal(t.db.q("SELECT resolution r FROM order_attention WHERE order_id = ?", t.orderId)[0].r, "cleared");
  });
}

test("a hold that starts after shipping, then delivery: shipped > needs_attention > delivered", async () => {
  const t = await reach.shipped();
  const id = job(t).supplier_order_id;
  sup.flag(id, { has_issue: true });
  await tick(t, holdUntil(t) + 120);
  drove(t, "shipped > needs_attention");
  sup.advance(id, "delivered");
  await tick(t, holdUntil(t) + 180);
  drove(t, "needs_attention > delivered");
});

// ── refunds ─────────────────────────────────────────────────────────────────
test("a failed refund paid from the provider dashboard instead: the order ends refunded", async () => {
  const t = await reach.refund_failed();
  pay.dashboardRefund(order(t).payment_intent_id, order(t).captured_minor);
  await quiet(() => deliver(t, "charge.refunded", "ch_tr", { payment_intent: order(t).payment_intent_id }));
  drove(t, "refund_failed > refund_pending", "refund_pending > refunded");
  assert.equal(order(t).refunded_minor, order(t).captured_minor);
});
