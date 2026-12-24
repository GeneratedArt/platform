// REL-403 (#59): POST /v1/orders/:id/checkout — a new attempt expires and
// reads back the previous session before opening attempt n+1.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedSession, seedMember, seedAccount } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
});

let n = 0;
async function withOrder(over = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", ...over });
  const account = seedMember(db, `a${++n}@example.test`);
  const s = seedSession(db, account);
  const call = caller(W.default, env);
  const { proofId } = seedOrderableProof(db, account);
  const q = await call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proofId, ship_to: ADDRESSES.DE } });
  const o = await call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `k-${n}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const id = o.json.order.id;
  const sid = () => db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC", id)[0].session_id;
  const resume = () => call("POST", `/v1/orders/${id}/checkout`, { cookie: s.cookie });
  return { db, env, account, cookie: s.cookie, call, id, sid, resume, firstUrl: o.json.checkout.url };
}

const ops = (from) => pay.calls.slice(from).map((c) => c.op);

test("attempt open: same URL, no new session", async () => {
  const t = await withOrder();
  const r = await t.resume();
  assert.equal(r.status, 200);
  assert.equal(r.json.checkout.url, t.firstUrl);
  assert.equal(pay.sessions.size, 1);
});

test("attempt lapsed at the provider: expire, retrieve, then create with checkout:{order}:2, in that order", async () => {
  const t = await withOrder();
  pay.lapse(t.sid());
  const mark = pay.calls.length;
  const r = await t.resume();
  assert.equal(r.status, 200, r.text);
  assert.notEqual(r.json.checkout.url, t.firstUrl);
  const seq = ops(mark);
  const i = seq.indexOf("expireSession"), j = seq.lastIndexOf("retrieveSession"), k = seq.indexOf("createCheckoutSession");
  assert.ok(i >= 0 && i < j && j < k, seq.join(","));
  assert.equal(pay.calls.at(-1).input.idempotencyKey, `checkout:${t.id}:2`);
  const atts = t.db.q("SELECT attempt_no, status FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no", t.id).map((a) => `${a.attempt_no}:${a.status}`);
  assert.deepEqual(atts, ["1:expired", "2:open"]);
  assert.equal(t.db.q("SELECT current_attempt_no c FROM orders WHERE id = ?", t.id)[0].c, 2);
  const kinds = t.db.q("SELECT kind FROM order_events WHERE order_id = ? ORDER BY seq", t.id).map((e) => e.kind);
  assert.deepEqual(kinds, ["status_changed", "attempt_opened", "attempt_closed", "attempt_opened"]);
});

test("attempt near its expiry: the open session is expired at the provider first", async () => {
  const t = await withOrder();
  pay.sessions.get(t.sid()).expiresAt = Math.floor(Date.now() / 1000) + 30;
  const mark = pay.calls.length;
  const r = await t.resume();
  assert.equal(r.status, 200);
  assert.deepEqual(ops(mark), ["retrieveSession", "expireSession", "retrieveSession", "createCheckoutSession"]);
});

test("read-back shows complete: no attempt 2, 409 already_paid", async () => {
  const t = await withOrder();
  const sid = t.sid();
  // Paid in another tab between the retrieve and the expire.
  pay.sessions.get(sid).expiresAt = Math.floor(Date.now() / 1000) + 10;
  pay.script.expireSession = () => { pay.complete(sid); throw new W.PaymentError("invalid_request", "not open", 400); };
  const r = await t.resume();
  assert.deepEqual([r.status, r.json.error], [409, "already_paid"]);
  assert.equal(t.db.q("SELECT count(*) n FROM checkout_attempts WHERE order_id = ?", t.id)[0].n, 1);
  assert.equal(pay.count("createCheckoutSession"), 1);
});

test("payable window over: not_payable; an order already paid: already_paid; other owner 404", async () => {
  let t = await withOrder({ ORDER_PAYABLE_HOURS: "1" });
  t.db.raw.prepare("UPDATE orders SET created_at = created_at - 7200 WHERE id = ?").run(t.id);
  let r = await t.resume();
  assert.deepEqual([r.status, r.json.error], [409, "not_payable"]);
  t = await withOrder();
  t.db.raw.prepare("UPDATE orders SET captured_minor = 1, status = 'paid' WHERE id = ?").run(t.id);
  r = await t.resume();
  assert.deepEqual([r.status, r.json.error], [409, "already_paid"]);
  const other = seedSession(t.db, seedAccount(t.db));
  r = await t.call("POST", `/v1/orders/${t.id}/checkout`, { cookie: other.cookie });
  assert.equal(r.status, 404);
});

test("snapshot unchanged by a later proof; a resumed session is built from the snapshot", async () => {
  const t = await withOrder();
  const before = JSON.stringify(t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.id));
  seedOrderableProof(t.db, t.account); // a new proof (new crop) for another piece
  t.db.raw.exec("UPDATE variants SET unit_amount_minor = 9999"); // a later price change
  pay.lapse(t.sid());
  await t.resume();
  assert.equal(JSON.stringify(t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.id)), before);
  const last = pay.calls.filter((c) => c.op === "createCheckoutSession").at(-1).input;
  assert.equal(last.unitAmountMinor, 1234);
});

test("provider down during resume: 502, attempt stays as it was", async () => {
  const t = await withOrder();
  pay.script.retrieveSession = () => { throw new W.PaymentError("timeout"); };
  const r = await t.resume();
  assert.deepEqual([r.status, r.json.error], [502, "payment_provider_unavailable"]);
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", t.id)[0].status, "open");
});
