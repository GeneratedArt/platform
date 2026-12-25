// REL-403 (#59): POST /v1/orders and GET /v1/orders/:id with the fake
// payment client, the mock supplier and synthetic pieces.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, beforeEach, mock } from "node:test";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, seedMember, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, giveConsent, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";

const POLICIES = JSON.parse(readFileSync(new URL("../../../_data/policies.json", import.meta.url), "utf8"));
const W = await loadCommerceWorker();
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
});

let n = 0;
export function setup(over = {}) {
  const db = commerceDb();
  const env = makeEnv({
    CONSUMER_DB: db,
    SUPPLIER: "mock",
    PAYMENT_PROVIDER: "fake",
    CHECKOUT_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft",
    SITE_ORIGIN: "https://generatedart.com",
    ...over,
  });
  const email = `buyer${++n}@example.test`;
  const account = seedMember(db, email);
  const s = seedSession(db, account);
  return { db, env, account, email, cookie: s.cookie, call: caller(W.default, env) };
}

async function quote(t, proofId, ship = ADDRESSES.DE) {
  const r = await t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { proof_id: proofId, ship_to: ship } });
  assert.equal(r.status, 201, r.text);
  return r.json.quote;
}
const key = () => `key-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const order = (t, quoteId, k = key(), extra = {}) => t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: quoteId, ...extra }, headers: { "Idempotency-Key": k } });

test("create: one order, snapshot from the quote, attempt 1 open with key checkout:{order}:1", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const r = await order(t, q.id);
  assert.equal(r.status, 201, r.text);
  const o = r.json.order;
  assert.equal(o.status, "awaiting_payment");
  assert.equal(o.total_minor, 1345);
  assert.match(o.public_number, /^GA-/);
  assert.match(r.json.checkout.url, /^https:\/\/pay\.example\.test\//);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const att = t.db.q("SELECT * FROM checkout_attempts WHERE order_id = ?", o.id);
  assert.equal(att.length, 1);
  assert.equal(att[0].status, "open");
  assert.equal(att[0].idempotency_key, `checkout:${o.id}:1`);
  assert.equal(t.db.q("SELECT state FROM quotes WHERE id = ?", q.id)[0].state, "redeemed");
  const snap = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", o.id)[0];
  assert.equal(snap.terms_text_sha256, POLICIES.versions.find((v) => v.kind === "sale_terms" && v.version === snap.terms_version).text_sha256);
  assert.equal(snap.total_minor, 1345);
  assert.equal(snap.contact_email, t.email);
  assert.ok(snap.print_consent_event_id);
  const ev = t.db.q("SELECT seq, kind FROM order_events WHERE order_id = ? ORDER BY seq", o.id).map((e) => `${e.seq}:${e.kind}`);
  assert.deepEqual(ev, ["0:status_changed", "1:attempt_opened"]);
});

test("payload: snapshot amount and currency, one country, verified email, order id; nothing about the piece", async () => {
  const t = setup();
  const { proofId, pieceId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const r = await order(t, q.id);
  const sent = pay.calls.find((c) => c.op === "createCheckoutSession").input;
  assert.equal(sent.idempotencyKey, `checkout:${r.json.order.id}:1`);
  assert.equal(sent.unitAmountMinor, 1234);
  assert.equal(sent.shippingAmountMinor, 111);
  assert.equal(sent.currency, "EUR");
  assert.equal(sent.country, "DE");
  assert.equal(sent.customerEmail, t.email);
  assert.equal(sent.orderId, r.json.order.id);
  assert.equal(sent.successUrl, `https://generatedart.com/checkout/return/?o=${r.json.order.id}`);
  const s = JSON.stringify(sent);
  for (const leak of [pieceId, proofId, "masters/", "png", "Musterstra"]) assert.ok(!s.includes(leak), leak);
});

test("two concurrent creates with the same key: one order, one open attempt, same id and URL", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const k = key();
  const [a, b] = await Promise.all([order(t, q.id, k), order(t, q.id, k)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.json.order.id, b.json.order.id);
  assert.equal(a.json.checkout.url, b.json.checkout.url);
  assert.equal(t.db.q("SELECT count(*) n FROM orders")[0].n, 1);
  assert.equal(t.db.q("SELECT count(*) n FROM checkout_attempts WHERE status = 'open'")[0].n, 1);
  for (const c of pay.calls.filter((c) => c.op === "createCheckoutSession")) assert.equal(c.input.idempotencyKey, `checkout:${a.json.order.id}:1`);
  assert.equal(pay.sessions.size, 1);
});

test("two tabs, two keys, one quote: one order; a fresh quote for the same proof meets open_order_exists", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const a = await order(t, q.id);
  const b = await order(t, q.id);
  assert.equal(b.status, 200);
  assert.equal(b.json.order.id, a.json.order.id);
  assert.equal(t.db.q("SELECT count(*) n FROM orders")[0].n, 1);
  const q2 = await quote(t, proofId);
  const c = await order(t, q2.id);
  assert.deepEqual([c.status, c.json.error, c.json.order_id], [409, "open_order_exists", a.json.order.id]);
});

test("paid order for the proof: 409 paid_order_exists unless confirm_duplicate", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const a = await order(t, (await quote(t, proofId)).id);
  t.db.raw.prepare("UPDATE orders SET captured_minor = 1345 WHERE id = ?").run(a.json.order.id);
  t.db.raw.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(a.json.order.id);
  const q2 = await quote(t, proofId);
  const b = await order(t, q2.id);
  assert.deepEqual([b.status, b.json.error], [409, "paid_order_exists"]);
  const c = await order(t, q2.id, key(), { confirm_duplicate: true });
  assert.equal(c.status, 201);
});

test("gates: key required, guest without email, no consent, withdrawn consent, sample, master, expired quote, terms changed", async () => {
  let t = setup();
  let p = seedOrderableProof(t.db, t.account);
  let q = await quote(t, p.proofId);
  let r = await t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: q.id } });
  assert.deepEqual([r.status, r.json.error], [400, "idempotency_key_required"]);
  r = await t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: q.id }, headers: { "Idempotency-Key": "short" } });
  assert.equal(r.json.error, "idempotency_key_required");
  r = await order(t, q.id, key(), { total_minor: 1 });
  assert.deepEqual([r.status, r.json.error], [400, "unknown_field"]);

  // Guest: no verified email.
  const guest = seedAccount(t.db);
  const gs = seedSession(t.db, guest);
  r = await t.call("POST", "/v1/orders", { cookie: gs.cookie, body: { quote_id: q.id }, headers: { "Idempotency-Key": key() } });
  assert.deepEqual([r.status, r.json.error], [403, "email_verification_required"]);

  t = setup();
  p = seedOrderableProof(t.db, t.account, { consent: false });
  q = await quote(t, p.proofId);
  assert.deepEqual([(r = await order(t, q.id)).status, r.json.error], [403, "consent_required"]);
  giveConsent(t.db, t.account, "given");
  await new Promise((res) => setTimeout(res, 1100));
  giveConsent(t.db, t.account, "withdrawn");
  assert.deepEqual([(r = await order(t, q.id)).status, r.json.error], [403, "consent_required"]);

  for (const [opts, error] of [[{ masterReady: false }, "master_unavailable"], [{ shaMismatch: true }, "master_unavailable"]]) {
    t = setup();
    p = seedOrderableProof(t.db, t.account, opts);
    q = await quote(t, p.proofId);
    r = await order(t, q.id);
    assert.deepEqual([r.status, r.json.error], [409, error], JSON.stringify(opts));
  }

  t = setup();
  p = seedOrderableProof(t.db, t.account);
  q = await quote(t, p.proofId);
  t.db.raw.prepare("UPDATE quotes SET expires_at = 1 WHERE id = ?").run(q.id);
  assert.deepEqual([(r = await order(t, q.id)).status, r.json.error], [409, "quote_expired"]);

  t = setup({ TERMS_VERSION: "0.1.0-draft" });
  p = seedOrderableProof(t.db, t.account);
  q = await quote(t, p.proofId);
  t.env.TERMS_VERSION = "0.2.0";
  assert.deepEqual([(r = await order(t, q.id)).status, r.json.error], [409, "quote_expired"]);

  // Another account's quote looks missing.
  t = setup();
  const other = seedMember(t.db, "other@example.test");
  const os = seedSession(t.db, other);
  p = seedOrderableProof(t.db, t.account);
  q = await quote(t, p.proofId);
  r = await t.call("POST", "/v1/orders", { cookie: os.cookie, body: { quote_id: q.id }, headers: { "Idempotency-Key": key() } });
  assert.deepEqual([r.status, r.json.error], [404, "not_found"]);
});

test("checkout closed and provider failures: 503 when off; 502 keeps the order and a retry reuses the key", async () => {
  let t = setup({ CHECKOUT_ENABLED: "0" });
  let r = await order(t, "qt_x");
  assert.deepEqual([r.status, r.json.error], [503, "checkout_closed"]);
  t = setup({ SITE_ORIGIN: undefined });
  assert.equal((await order(t, "qt_x")).status, 503);

  t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  pay.script.createCheckoutSession = () => { throw new W.PaymentError("timeout"); };
  const k = key();
  r = await order(t, q.id, k);
  assert.deepEqual([r.status, r.json.error], [502, "payment_provider_unavailable"]);
  const id = r.json.order_id;
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", id)[0].status, "creating");
  pay.script = {};
  r = await order(t, q.id, k);
  assert.equal(r.status, 200);
  assert.equal(r.json.order.id, id);
  const keys = pay.calls.filter((c) => c.op === "createCheckoutSession").map((c) => c.input.idempotencyKey);
  assert.deepEqual(keys, [`checkout:${id}:1`, `checkout:${id}:1`]);
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", id)[0].status, "open");
});

test("fake refused in production: the order exists and the answer is 502", async () => {
  const t = setup({ ENVIRONMENT: "production", SUPPLIER: undefined });
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const r = await order(t, q.id);
  assert.deepEqual([r.status, r.json.error], [502, "payment_provider_unavailable"]);
  assert.equal(pay.count(), 0);
});

test("proofs/masters/consent tables absent: 503 checkout_closed", async () => {
  const db = commerceDb({ withProofs: false });
  const env = makeEnv({ CONSUMER_DB: db, PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com" });
  const account = seedMember(db, "x@example.test");
  const s = seedSession(db, account);
  const { quoteRow, insertQuoteRow } = await import("./fixtures/commerce/builders.mjs");
  const q = insertQuoteRow(db, quoteRow(account, "pf_x"));
  const r = await caller(W.default, env)("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.id }, headers: { "Idempotency-Key": key() } });
  assert.deepEqual([r.status, r.json.error], [503, "checkout_closed"]);
});

test("GET /v1/orders/:id: same 404 body for unknown id, other account and no session; owner sees masked view", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const r0 = await order(t, (await quote(t, proofId)).id);
  const id = r0.json.order.id;
  const other = seedSession(t.db, seedAccount(t.db));
  const bodies = [
    await t.call("GET", `/v1/orders/ord_${"0".repeat(32)}`, { cookie: t.cookie, origin: null }),
    await t.call("GET", `/v1/orders/${id}`, { cookie: other.cookie, origin: null }),
    await t.call("GET", `/v1/orders/${id}`, { origin: null }),
    await t.call("GET", `/v1/orders/${id}`, { cookie: "__Host-ga_c=" + "x".repeat(43), origin: null }),
    await t.call("GET", `/v1/orders/nonsense`, { cookie: t.cookie, origin: null }),
  ];
  for (const b of bodies) {
    assert.equal(b.status, 404);
    const { request_id, ...rest } = b.json;
    assert.deepEqual(rest, { error: "not_found" });
  }
  const r = await t.call("GET", `/v1/orders/${id}`, { cookie: t.cookie, origin: null });
  assert.equal(r.status, 200);
  const o = r.json.order;
  assert.equal(o.display_state, "abandoned");
  assert.deepEqual(o.destination_masked, { country: "DE", postal_code: "10•••" });
  assert.deepEqual(o.items, [{ title: "Giclée print", size_label: "30 × 40 cm", qty: 1, unit_minor: 1234, paper: "Cotton rag, matte" }].map((x) => ({ ...x, title: o.items[0].title })));
  assert.equal(o.can_resume, true);
  // #68: the owner's own destination carries the full postal code; the
  // street, email and provider hosts never appear.
  assert.equal(o.destination.postal_code, "10115");
  for (const leak of ["Musterstra", t.email, "pay.example.test"]) assert.ok(!r.text.includes(leak), leak);
  assert.equal(r.text.split("10115").length - 1, 1, "postal code only in destination");
});

test("display states from server state: abandoned, declined, expired, pending (complete, not yet paid), paid via the refresh claim", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const id = (await order(t, (await quote(t, proofId)).id)).json.order.id;
  const sid = t.db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ?", id)[0].session_id;
  const view = async () => {
    await new Promise((r) => setTimeout(r, 0));
    t.env.RATE_LIMIT = new (t.env.RATE_LIMIT.constructor)();
    return (await t.call("GET", `/v1/orders/${id}?refresh=1`, { cookie: t.cookie, origin: null })).json.order.display_state;
  };
  assert.equal(await view(), "abandoned");
  pay.decline(sid);
  assert.equal(await view(), "declined");
  pay.sessions.get(sid).lastPaymentError = null;
  pay.lapse(sid);
  assert.equal(await view(), "expired");
  pay.sessions.get(sid).status = "open";
  pay.complete(sid, { paymentStatus: "unpaid" });
  assert.equal(await view(), "pending");
  pay.complete(sid);
  assert.equal(await view(), "paid");
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", id)[0].status, "paid");
});

// The refresh limit uses checkRateLimit's fixed 5 s window (keyed on
// floor(now / 5)); a burst crossing a boundary reads twice. Pin Date.now to
// the middle of the next real window so the open checkout session stays
// valid (#245).
function pinClock(startMs) {
  let t = startMs;
  mock.method(Date, "now", () => t);
  return { advance: (ms) => (t += ms) };
}

test("a refresh that did not read the provider repeats the last answer, or says checking: never a guessed abandoned", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const id = (await order(t, (await quote(t, proofId)).id)).json.order.id;
  const sid = t.db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ?", id)[0].session_id;
  const clock = pinClock((Math.floor(Date.now() / 5000) + 1) * 5000 + 1000);
  const get = async (q = "?refresh=1") => (await t.call("GET", `/v1/orders/${id}${q}`, { cookie: t.cookie, origin: null })).json.order.display_state;
  const down = () => { pay.script.retrieveSession = () => { throw new W.PaymentError("unavailable", "down"); }; };
  try {
    for (const [set, state] of [
      [() => pay.decline(sid), "declined"],
      [() => { pay.sessions.get(sid).lastPaymentError = null; pay.complete(sid, { paymentStatus: "unpaid" }); }, "pending"],
    ]) {
      set();
      assert.equal(await get(), state, "read");
      clock.advance(1000);
      const reads = pay.count("retrieveSession");
      assert.equal(await get(), state, "a reload inside the limit");
      assert.equal(pay.count("retrieveSession"), reads, "no second read");
      clock.advance(5000);
    }
    // The provider is down: the last answer holds for 10 s, then it is unknown.
    down();
    assert.equal(await get(), "pending");
    clock.advance(10000);
    assert.equal(await get(), "checking");
    clock.advance(1000);
    assert.equal(await get(), "checking", "limited, and still nothing known");
    // It comes back.
    delete pay.script.retrieveSession;
    clock.advance(5000);
    assert.equal(await get(), "pending");
    // A new attempt never inherits the answer of the one before it.
    t.db.raw.prepare("UPDATE checkout_attempts SET id = 'att_other' WHERE order_id = ?").run(id);
    clock.advance(10); // the same 5 s window: no read
    assert.equal(await get(), "checking");
    // Only a state name and a time are kept.
    const kept = [];
    for (const { name } of (await t.env.RATE_LIMIT.list({ prefix: "order_read:" })).keys) kept.push(JSON.parse(await t.env.RATE_LIMIT.get(name)));
    assert.ok(kept.length > 0);
    for (const v of kept) assert.deepEqual(Object.keys(v).sort(), ["at", "state"]);
  } finally {
    mock.restoreAll();
  }
});

test("a broken cache never breaks the order read: the answer is checking inside the limit", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const id = (await order(t, (await quote(t, proofId)).id)).json.order.id;
  const sid = t.db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ?", id)[0].session_id;
  pay.decline(sid);
  const kv = t.env.RATE_LIMIT;
  const broken = (k) => String(k).startsWith("order_read:");
  t.env.RATE_LIMIT = new Proxy(kv, { get: (o, p) => (p === "get" || p === "put") ? (k, ...a) => (broken(k) ? Promise.reject(new Error("kv down")) : o[p](k, ...a)) : (typeof o[p] === "function" ? o[p].bind(o) : o[p]) });
  const clock = pinClock((Math.floor(Date.now() / 5000) + 1) * 5000 + 1000);
  try {
    const get = async () => (await t.call("GET", `/v1/orders/${id}?refresh=1`, { cookie: t.cookie, origin: null }));
    assert.equal((await get()).json.order.display_state, "declined");
    clock.advance(1000);
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.json.order.display_state, "checking");
  } finally {
    mock.restoreAll();
  }
});

test("refresh is limited to one provider read per 5 s per order", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const id = (await order(t, (await quote(t, proofId)).id)).json.order.id;
  const clock = pinClock((Math.floor(Date.now() / 5000) + 1) * 5000 + 2500); // after the order was created
  try {
    const before = pay.count("retrieveSession");
    for (let i = 0; i < 4; i++) {
      await t.call("GET", `/v1/orders/${id}?refresh=1`, { cookie: t.cookie, origin: null });
      clock.advance(10);
    }
    assert.equal(pay.count("retrieveSession") - before, 1);
    // The next window allows one more read.
    clock.advance(5000);
    await t.call("GET", `/v1/orders/${id}?refresh=1`, { cookie: t.cookie, origin: null });
    assert.equal(pay.count("retrieveSession") - before, 2);
  } finally {
    mock.restoreAll();
  }
});

test("refresh: concurrent reads for one order in one window make one provider read (#245)", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const id = (await order(t, (await quote(t, proofId)).id)).json.order.id;
  pinClock((Math.floor(Date.now() / 5000) + 1) * 5000 + 2500);
  try {
    const before = pay.count("retrieveSession");
    const all = await Promise.all([0, 1, 2, 3].map(() => t.call("GET", `/v1/orders/${id}?refresh=1`, { cookie: t.cookie, origin: null })));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200], "every caller still gets the order");
    // One isolate, mocked KV. Workers KV itself is not atomic across
    // isolates, so in production the limit is best-effort, not exact.
    assert.equal(pay.count("retrieveSession") - before, 1);
  } finally {
    mock.restoreAll();
  }
});

test("logs carry codes and ids only", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  pay.script.createCheckoutSession = () => { throw new W.PaymentError("unavailable", "x", 503); };
  const logs = JSON.stringify(await captureLogs(() => order(t, q.id)));
  assert.ok(logs.includes("order_payment_error"));
  for (const s of [t.email, "Musterstra", "10115", "pay.example.test"]) assert.ok(!logs.includes(s), s);
});
