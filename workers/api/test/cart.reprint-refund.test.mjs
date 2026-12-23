// REL-409 (#89), from the review of #352: an operator prints ONE print of a delivered order again for
// free, and the supplier drops that reprint. What is paid back by itself?
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { caller } from "./helpers/app.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import { ADDRESSES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, loadCommerceWorker, seedOrderableProof, signWebhook } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const OPS = "ops-token-0123456789abcdef0123456789abcdef";
let pay, sup;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
});
async function delivered() {
  const db = commerceDb(), bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", CART_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY,
    PUBLIC_API_BASE: "https://api.example.test", OPS_ACTION_TOKEN: OPS,
  });
  const account = seedMember(db, "rvmoney@example.test");
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const items = [];
  for (const [text, quantity] of [["\x89PNG one", 5], ["\x89PNG two", 1]]) {
    const b = new TextEncoder().encode(text);
    const p = seedOrderableProof(db, account, { masterSha: sha256hex(b) });
    await bucket.put(db.q("SELECT master_key k FROM proofs WHERE id = ?", p.proofId)[0].k, b, { httpMetadata: { contentType: "image/png" } });
    await call("PUT", `/v1/cart/items/${p.proofId}`, { cookie, body: { quantity } });
    items.push({ proof_id: p.proofId, quantity });
  }
  const q = await quiet(() => call("POST", "/v1/quotes", { cookie, body: { items, ship_to: ADDRESSES.DE } }));
  const o = await quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "rv-money-0123456789abcdef" } }));
  const orderId = o.json.order.id;
  const sid = db.q("SELECT session_id s FROM checkout_attempts")[0].s;
  pay.complete(sid);
  const evt = JSON.stringify({ id: "evt_rvm", type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
  await quiet(() => call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  const tick = (seq, extra = 1) => {
    const j = db.q("SELECT j.id, f.hold_until h FROM production_jobs j JOIN job_fulfilment f ON f.job_id = j.id WHERE j.seq = ?", seq)[0];
    return quiet(() => W.tick(env, { order_id: orderId, job_id: j.id }, j.h + extra));
  };
  const supplierId = (seq) => db.q("SELECT supplier_order_id s FROM production_jobs WHERE seq = ?", seq)[0].s;
  await tick(1);
  sup.advance(supplierId(1), "delivered");
  await tick(1, 99);
  assert.equal(db.q("SELECT status s FROM orders")[0].s, "delivered");
  let n = 0;
  const ops = (action, params = {}) => quiet(() => call("POST", `/v1/internal/orders/${orderId}/actions`, { origin: null, body: { action, params, reason: "synthetic review action", idempotency_key: `rv-ops-${++n}-0123456789`, operator: "ops-test" }, headers: { Authorization: `Bearer ${OPS}` } }));
  return { db, env, orderId, tick, supplierId, ops, total: q.json.quote.total.amount_minor, unit: q.json.quote.lines[1].unit_minor };
}

test("a free reprint of print 2 that the supplier cancels pays back at most print 2, not the five delivered copies of print 1", async () => {
  const t = await delivered();
  const r = await t.ops("reprint", { line_nos: [2] });
  assert.equal(r.status, 200, r.text);
  await t.tick(2);
  sup.flag(t.supplierId(2), { cancelled: true });
  await t.tick(2, 99);
  const refunds = t.db.q("SELECT amount_minor, reason, requested_by FROM refunds");
  assert.ok(refunds.reduce((s, x) => s + x.amount_minor, 0) <= t.unit, "only the print that was not delivered is owed");
});

test("a free reprint of print 2 that the supplier refuses, left until the deadline, pays back at most print 2", async () => {
  const t = await delivered();
  await t.ops("reprint", { line_nos: [2] });
  sup.script.createOrder = () => { throw new W.SupplierError("rejected", "asset", 400); };
  await t.tick(2);
  const att = t.db.q("SELECT deadline_at d, reason FROM order_attention WHERE resolved_at IS NULL")[0];
  assert.ok(att);
  await quiet(() => W.expireAttention(t.env, att.d + 1));
  const refunds = t.db.q("SELECT amount_minor, reason FROM refunds");
  assert.ok(refunds.reduce((s, x) => s + x.amount_minor, 0) <= t.unit);
});

test("a reprint of print 2 that is stuck at the supplier pages at the deadline: nothing is cancelled or paid back by itself", async () => {
  const t = await delivered();
  await t.ops("reprint", { line_nos: [2] });
  await t.tick(2);
  sup.flag(t.supplierId(2), { has_issue: true });
  await t.tick(2, 99);
  const att = t.db.q("SELECT deadline_at d FROM order_attention WHERE resolved_at IS NULL")[0];
  assert.ok(att);
  assert.equal((await quiet(() => W.expireAttention(t.env, att.d + 1))).blocked, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds")[0].n, 0);
  assert.equal(sup.count("cancelOrder"), 0);
});

test("a print the operator already refunded is not paid back again when its reprint fails; the order is delivered again", async () => {
  const t = await delivered();
  await t.ops("reprint", { line_nos: [2] });
  await t.tick(2);
  assert.equal((await t.ops("refund", { line_no: 2 })).status, 200);
  sup.flag(t.supplierId(2), { cancelled: true });
  await t.tick(2, 99);
  await quiet(() => W.sweepFailedJobs(t.env));
  assert.deepEqual(t.db.q("SELECT amount_minor a FROM refunds").map((r) => r.a), [t.unit]);
  assert.equal(t.db.q("SELECT status s FROM orders")[0].s, "delivered");
});

test("a reprint of the whole order that fails still pays back everything", async () => {
  const t = await delivered();
  await t.ops("reprint");
  await t.tick(2);
  sup.flag(t.supplierId(2), { cancelled: true });
  await t.tick(2, 99);
  assert.deepEqual(t.db.q("SELECT amount_minor a FROM refunds").map((r) => r.a), [t.total]);
});
