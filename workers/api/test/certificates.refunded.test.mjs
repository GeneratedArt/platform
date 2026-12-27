// REL-507 (#86), from the review of #346. Refund completes while a dispute is open, print ships meanwhile, dispute is won.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, signWebhook } from "./fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
let sup, pay;
beforeEach(() => { sup = new W.MockSupplier(); W.resetMockSupplier(sup); pay = new W.FakePayments(); W.resetFakePayments(pay); W.registerOrderMailer(null); });
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
let k = 0;
const ops = (t, action, params = {}) => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "review synthetic reason", idempotency_key: `rev-${++k}-0123456789`, operator: "op-1", params } }));
test("a fully refunded order never holds a valid certificate", async () => {
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1", CERTIFICATES_ENABLED: "1" } });
  const P = { order_id: t.orderId, job_id: t.jobId };
  const h = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  await quiet(() => W.tick(t.env, P, h + 1));
  const so = t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s;
  const o = () => t.db.q("SELECT * FROM orders")[0];
  assert.equal(o().status, "in_production");
  // operator refunds in full without cancelling the print; provider answers "pending"
  { const r = await ops(t, "refund", { without_supplier_cancel: true }); assert.equal(r.status, 200, r.text); }
  const rf = t.db.q("SELECT * FROM refunds")[0];
  const d = pay.dispute(o().payment_intent_id);
  await quiet(() => W.applyDisputeEvent(t.env, d));
  assert.equal(o().status, "disputed");
  sup.advance(so, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(t.env, P, h + 60));
  if (rf.state === "pending") await quiet(() => W.applyRefundEvent(t.env, { ...pay.refunds.get(rf.provider_refund_id), status: "succeeded" }));
  assert.equal(o().refunded_minor, o().captured_minor);
  pay.setDispute(d.id, "won");
  await quiet(() => W.applyDisputeEvent(t.env, pay.disputes.get(d.id)));
  const c = t.db.q("SELECT status FROM certificates");
  assert.ok(!c.some((x) => x.status === "valid"));
});
test("refunded in full while in production, then shipped: no valid certificate", async () => {
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1", CERTIFICATES_ENABLED: "1" } });
  const P = { order_id: t.orderId, job_id: t.jobId };
  const h = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  await quiet(() => W.tick(t.env, P, h + 1));
  const so = t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s;
  assert.equal((await ops(t, "refund", { without_supplier_cancel: true })).status, 200);
  const rf = t.db.q("SELECT * FROM refunds")[0];
  await quiet(() => W.applyRefundEvent(t.env, { ...pay.refunds.get(rf.provider_refund_id), status: "succeeded" }));
  sup.advance(so, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(t.env, P, h + 60));
  const o = t.db.q("SELECT status, refunded_minor r, captured_minor c FROM orders")[0];
  assert.equal(o.r, o.c);
  assert.deepEqual(t.db.q("SELECT status FROM certificates WHERE status = 'valid'"), []);
});
test("paid twice, the extra payment returned in full, then shipped: the print has its certificate", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1", CERTIFICATES_ENABLED: "1" } });
  const P = { order_id: t.orderId, job_id: t.jobId };
  const webhook = async (event) => { const raw = JSON.stringify({ livemode: false, ...event }); const r = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: raw, headers: { "Stripe-Signature": signWebhook(raw) } })); assert.equal(r.status, 200, r.text); };
  // An older payment page of the same order is paid as well.
  const old = structuredClone(pay.sessions.get(t.sid));
  Object.assign(old, { id: "cs_fake_old", paymentIntentId: "pi_second" });
  pay.sessions.set(old.id, old);
  t.db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, session_id, status, idempotency_key, created_at, closed_at) SELECT 'att_old', order_id, 99, provider, 'cs_fake_old', 'expired', 'checkout:' || order_id || ':99', created_at, created_at FROM checkout_attempts LIMIT 1").run();
  await webhook({ id: "evt_second", type: "checkout.session.completed", data: { object: { id: old.id } } });
  const back = [...pay.refunds.values()].find((r) => r.paymentIntentId === "pi_second");
  pay.setRefund(back.id, "succeeded");
  await webhook({ id: "evt_back", type: "refund.updated", data: { object: { id: back.id } } });
  const o = t.db.q("SELECT refunded_minor r, captured_minor c FROM orders")[0];
  assert.equal(o.r, o.c, "precondition: as much went back as the order cost");

  const h = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  await quiet(() => W.tick(t.env, P, h + 1));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(t.env, P, h + 60));
  assert.equal(t.db.q("SELECT status s FROM orders")[0].s, "shipped");
  assert.deepEqual(t.db.q("SELECT status s FROM certificates").map((x) => x.s), ["valid"]);
});
