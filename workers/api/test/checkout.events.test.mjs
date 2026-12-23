// checkout_started and payment_result (#59, #60, #41): each is counted once
// for what happened, with closed values only.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test, beforeEach } from "node:test";
import { caller, loadModule } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
const ev = await loadModule("src/analytics/events.ts", "events");
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
  W.mockDatapoints.length = 0;
});

const SKU = "GA-PRINT-GICLEE-30X40";
const seen = (event) => W.mockDatapoints.filter((d) => d.blobs[0] === event).map((d) => d.blobs.slice(1).join(" "));
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;

async function ordered() {
  const db = commerceDb();
  db.raw.prepare("UPDATE variants SET sku = ?").run(SKU);
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: "whsec_test_fixture_0123456789", ANALYTICS_MOCK: "1", LOG_STRICT: "1" });
  const account = seedMember(db, `ev${++n}@example.test`);
  const cookie = seedSession(db, account).cookie;
  const call = caller(W.default, env);
  const { proofId } = seedOrderableProof(db, account);
  const q = await call("POST", "/v1/quotes", { cookie, body: { proof_id: proofId, ship_to: ADDRESSES.DE } });
  const create = () => call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `ev-${n}-0123456789abcdef` } });
  const o = await create();
  assert.equal(o.status, 201, o.text);
  const id = o.json.order.id;
  const sid = () => db.q("SELECT session_id s FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC", id)[0].s;
  // Past the 5 s limit on refreshes, but not past the once-a-day marker.
  const view = async () => {
    for (const k of [...env.RATE_LIMIT.map.keys()]) if (k.includes("order_refresh")) env.RATE_LIMIT.map.delete(k);
    return (await call("GET", `/v1/orders/${id}?refresh=1`, { cookie })).json.order.display_state;
  };
  const resume = () => call("POST", `/v1/orders/${id}/checkout`, { cookie });
  return { db, env, call, cookie, id, create, sid, view, resume };
}

test("every SKU and currency in a catalogue file is a value checkout_started accepts", () => {
  const dir = new URL("../catalog/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const f of files)
    for (const v of JSON.parse(readFileSync(new URL(f, dir), "utf8")).variants ?? [])
      assert.equal(ev.validate("checkout_started", { sku: v.sku.replace(/-/g, "_"), currency: v.currency }).ok, true, `${f}: ${v.sku} ${v.currency}`);
});

test("checkout_started: once per order, with the SKU and currency only; a replay and a second attempt add none", async () => {
  const t = await ordered();
  assert.deepEqual(seen("checkout_started"), ["GA_PRINT_GICLEE_30X40 EUR"]);
  await t.create();
  await pay.expireSession(t.sid());
  assert.equal((await quiet(t.resume)).status, 200);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM checkout_attempts WHERE order_id = ?", t.id)[0].n, 2);
  assert.deepEqual(seen("checkout_started"), ["GA_PRINT_GICLEE_30X40 EUR"]);
});

test("payment_result paid: once, whoever claims first and however often the news arrives", async () => {
  const t = await ordered();
  pay.complete(t.sid());
  assert.equal(await quiet(t.view), "paid");
  for (let i = 0; i < 3; i++) await quiet(() => deliver(t, "checkout.session.completed", t.sid()));
  assert.deepEqual(seen("payment_result"), ["paid"]);
});

test("payment_result unfulfillable: once for a wrong amount, also when the event is delivered again", async () => {
  const t = await ordered();
  pay.complete(t.sid(), { amount: 1 });
  for (let i = 0; i < 2; i++) await quiet(() => deliver(t, "checkout.session.completed", t.sid()));
  assert.equal(t.db.q("SELECT status s FROM orders WHERE id = ?", t.id)[0].s, "refund_pending");
  assert.deepEqual(seen("payment_result"), ["unfulfillable"]);
});

test("payment_result from the return page: each answer once, however often the page asks; an unread provider counts nothing", async () => {
  const t = await ordered();
  for (let i = 0; i < 3; i++) assert.equal(await t.view(), "abandoned");
  pay.decline(t.sid());
  for (let i = 0; i < 3; i++) assert.equal(await t.view(), "declined");
  assert.deepEqual(seen("payment_result"), ["abandoned", "declined"]);
  pay.sessions.get(t.sid()).lastPaymentError = null;
  pay.complete(t.sid(), { paymentStatus: "unpaid" });
  assert.equal(await t.view(), "pending");
  assert.deepEqual(seen("payment_result"), ["abandoned", "declined", "pending"]);
});

test("payment_result expired: once, by the event or the sweeper, whichever closes the attempt", async () => {
  const t = await ordered();
  await pay.expireSession(t.sid());
  for (let i = 0; i < 2; i++) await quiet(() => deliver(t, "checkout.session.expired", t.sid()));
  await quiet(() => W.runSweeper(t.env, { now: Math.floor(Date.now() / 1000) + 3600 }));
  assert.deepEqual(seen("payment_result"), ["expired"]);
  const u = await ordered();
  await pay.expireSession(u.sid());
  for (let i = 0; i < 2; i++) await quiet(() => W.runSweeper(u.env, { now: Math.floor(Date.now() / 1000) + 3600 * (i + 1) }));
  assert.deepEqual(seen("payment_result"), ["expired", "expired"]);
});

test("nothing written for an event names an order, account, attempt or session", async () => {
  const t = await ordered();
  pay.complete(t.sid());
  await quiet(t.view);
  const all = JSON.stringify(W.mockDatapoints);
  for (const id of [t.id, t.sid(), ...Object.values(t.db.q("SELECT account_id, piece_id, proof_id, quote_id, public_number FROM orders")[0])]) assert.ok(!all.includes(id), id);
});
