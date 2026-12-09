// REL-404 (#60): signed webhook fixtures over the real router, the fake
// payment client and synthetic orders: duplicate, concurrent and
// out-of-order delivery, refusals, mismatches and payment recovery.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { createHmac } from "node:crypto";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedSession, seedMember, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const SECRET = "whsec_test_fixture_0123456789";
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
});

export function sign(raw, secret = SECRET, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
}
let evn = 0;
export const eventFor = (type, objectId, extra = {}) => ({ id: `evt_${++evn}`, type, livemode: false, data: { object: { id: objectId } }, ...extra });

let n = 0;
async function paidFlow(over = {}, proofOpts = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: SECRET, ...over });
  const email = `w${++n}@example.test`;
  const account = seedMember(db, email);
  const s = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account, proofOpts);
  const q = await call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  const o = await call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `wk-${n}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const id = o.json.order.id;
  const sid = (no) => db.q(`SELECT session_id FROM checkout_attempts WHERE order_id = ? ${no ? "AND attempt_no = " + no : ""} ORDER BY attempt_no DESC`, id)[0].session_id;
  const deliver = (evt, { raw, sig, headers = {} } = {}) => {
    const body = raw ?? JSON.stringify(evt);
    return call("POST", "/v1/webhooks/payments", { origin: null, body, headers: { "Stripe-Signature": sig ?? sign(body), ...headers } });
  };
  const status = () => db.q("SELECT status FROM orders WHERE id = ?", id)[0].status;
  const count = (sql) => db.q(sql, id)[0].n;
  return { db, env, account, email, cookie: s.cookie, call, id, sid, deliver, status, count, proof };
}

const completed = (sid) => eventFor("checkout.session.completed", sid);

test("same completed event five times: one paid order, one job, one inbox row, five 200s; a second event id adds nothing", async () => {
  const t = await paidFlow();
  pay.complete(t.sid(), { tax: 215 });
  const evt = completed(t.sid());
  for (let i = 0; i < 5; i++) {
    const r = await t.deliver(evt);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { received: true });
  }
  assert.equal(t.status(), "paid");
  assert.equal(t.count("SELECT count(*) n FROM production_jobs WHERE order_id = ? AND seq = 1 AND state = 'queued'"), 1);
  assert.equal(t.db.q("SELECT count(*) n FROM webhook_events")[0].n, 1);
  assert.equal(t.db.q("SELECT outcome FROM webhook_events")[0].outcome, "claimed");
  const second = eventFor("checkout.session.async_payment_succeeded", t.sid());
  const r = await t.deliver(second);
  assert.equal(r.status, 200);
  assert.equal(t.count("SELECT count(*) n FROM production_jobs WHERE order_id = ?"), 1);
  assert.equal(t.db.q("SELECT outcome FROM webhook_events WHERE event_id = ?", second.id)[0].outcome, "duplicate");
  const o = t.db.q("SELECT captured_minor, payment_intent_id, paid_at FROM orders WHERE id = ?", t.id)[0];
  assert.equal(o.captured_minor, 1345);
  assert.ok(o.payment_intent_id && o.paid_at);
});

test("20 parallel deliveries (same id and distinct ids): exactly one awaiting_payment -> paid event and one job", async () => {
  for (const sameId of [true, false]) {
    const t = await paidFlow();
    pay.complete(t.sid());
    const one = completed(t.sid());
    const rs = await Promise.all(Array.from({ length: 20 }, () => t.deliver(sameId ? one : completed(t.sid()))));
    assert.ok(rs.every((r) => r.status === 200 || r.status === 500), rs.map((r) => r.status).join());
    assert.equal(t.count("SELECT count(*) n FROM order_events WHERE order_id = ? AND from_status = 'awaiting_payment' AND to_status = 'paid'"), 1);
    assert.equal(t.count("SELECT count(*) n FROM production_jobs WHERE order_id = ?"), 1);
    assert.equal(t.count("SELECT count(*) n FROM refunds WHERE order_id = ?"), 0);
  }
});

test("out of order: an attempt-1 expired event after attempt 2 was paid leaves the order paid", async () => {
  const t = await paidFlow();
  const s1 = t.sid();
  pay.lapse(s1);
  assert.equal((await t.call("POST", `/v1/orders/${t.id}/checkout`, { cookie: t.cookie })).status, 200);
  const s2 = t.sid(2);
  pay.complete(s2);
  assert.equal((await t.deliver(completed(s2))).status, 200);
  assert.equal((await t.deliver(eventFor("checkout.session.expired", s1))).status, 200);
  assert.equal(t.status(), "paid");
  // An expired event for the paid session changes nothing either.
  assert.equal((await t.deliver(eventFor("checkout.session.expired", s2))).status, 200);
  assert.equal(t.status(), "paid");
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE session_id = ?", s2)[0].status, "complete");
});

test("expired event: re-fetch confirms, attempt marked expired, order status unchanged", async () => {
  const t = await paidFlow();
  pay.lapse(t.sid());
  const r = await t.deliver(eventFor("checkout.session.expired", t.sid()));
  assert.equal(r.status, 200);
  assert.equal(t.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", t.id)[0].status, "expired");
  assert.equal(t.status(), "awaiting_payment");
  // An expired event the provider does not confirm leaves the attempt alone.
  const t2 = await paidFlow();
  await t2.deliver(eventFor("checkout.session.expired", t2.sid()));
  assert.equal(t2.db.q("SELECT status FROM checkout_attempts WHERE order_id = ?", t2.id)[0].status, "open");
});

test("completed while the attempt is still `creating` with no session id: claims through the metadata", async () => {
  const t = await paidFlow();
  const sid = t.sid();
  t.db.raw.prepare("UPDATE checkout_attempts SET status = 'creating', session_id = NULL WHERE order_id = ?").run(t.id);
  pay.complete(sid);
  assert.equal((await t.deliver(completed(sid))).status, 200);
  assert.equal(t.status(), "paid");
  const a = t.db.q("SELECT status, session_id FROM checkout_attempts WHERE order_id = ?", t.id)[0];
  assert.deepEqual({ ...a }, { status: "complete", session_id: sid });
});

test("refusals: wrong signature, altered body, stale timestamp store nothing; keys reordered and spaced as signed verify", async () => {
  const t = await paidFlow();
  pay.complete(t.sid());
  const evt = completed(t.sid());
  const body = JSON.stringify(evt);
  let r = await t.deliver(evt, { sig: sign(body, "whsec_wrong") });
  assert.deepEqual([r.status, r.json.error], [400, "invalid_signature"]);
  assert.ok(!r.text.includes(t.sid()), "body not echoed");
  r = await t.deliver(evt, { raw: body.replace("completed", "completed "), sig: sign(body) });
  assert.equal(r.status, 400);
  r = await t.deliver(evt, { sig: sign(body, SECRET, Math.floor(Date.now() / 1000) - 400) });
  assert.equal(r.status, 400);
  r = await t.deliver(evt, { sig: "garbage" });
  assert.equal(r.status, 400);
  assert.equal(t.db.q("SELECT count(*) n FROM webhook_events")[0].n, 0);
  assert.equal(t.status(), "awaiting_payment");
  const odd = `{ "data" : { "object" : { "id" : "${t.sid()}" } } ,\n  "livemode":false, "type": "checkout.session.completed",   "id":"evt_odd" }`;
  r = await t.deliver(null, { raw: odd });
  assert.equal(r.status, 200, r.text);
  assert.equal(t.status(), "paid");
});

test("rotation: the previous secret still verifies", async () => {
  const t = await paidFlow({ STRIPE_WEBHOOK_SECRET: "whsec_new_0000000000", STRIPE_WEBHOOK_SECRET_PREV: SECRET });
  pay.complete(t.sid());
  assert.equal((await t.deliver(completed(t.sid()))).status, 200);
  assert.equal(t.status(), "paid");
});

test("unpaid complete session: no claim, alert raised", async () => {
  const t = await paidFlow();
  pay.complete(t.sid(), { paymentStatus: "unpaid" });
  const logs = JSON.stringify(await captureLogs(() => t.deliver(completed(t.sid()))));
  assert.equal(t.status(), "awaiting_payment");
  assert.ok(logs.includes("alert_payment_unpaid_complete"));
});

for (const [name, opts, setup] of [
  ["wrong amount", { amount: 1 }],
  ["wrong currency", { currency: "USD" }],
  ["wrong client_reference_id", { ref: "ord_someone_else" }],
  ["sample piece", {}, (t) => t.db.raw.prepare("UPDATE pieces SET is_sample = 1 WHERE id = ?").run(t.proof.pieceId)],
  ["master no longer ready", {}, (t) => t.db.raw.prepare("UPDATE master_renders SET state = 'expired' WHERE id = ?").run(t.proof.masterId)],
]) {
  test(`mismatch with money captured (${name}): paid_unfulfillable -> refund_pending, one full refund with key refund:{id}, no job; redelivery adds nothing`, async () => {
    const t = await paidFlow();
    if (setup) setup(t);
    const s = pay.complete(t.sid(), opts);
    const evt = completed(t.sid());
    assert.equal((await t.deliver(evt)).status, 200);
    assert.equal((await t.deliver(completed(t.sid()))).status, 200);
    assert.equal(t.status(), "refund_pending");
    const refunds = t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.id);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].reason, "unfulfillable");
    assert.equal(refunds[0].amount_minor, s.amountTotalMinor);
    assert.equal(refunds[0].state, "pending");
    assert.equal(t.count("SELECT count(*) n FROM production_jobs WHERE order_id = ?"), 0);
    const calls = pay.calls.filter((c) => c.op === "createRefund");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].input.idempotencyKey, `refund:${refunds[0].id}`);
    assert.equal(calls[0].input.amountMinor, s.amountTotalMinor);
  });
}

test("paid session for an order cancelled while unpaid: paid_unfulfillable then refund_pending", async () => {
  const t = await paidFlow();
  const o = t.db.q("SELECT version FROM orders WHERE id = ?", t.id)[0];
  t.db.raw.prepare("UPDATE orders SET status = 'cancelled', version = version + 1 WHERE id = ?").run(t.id);
  pay.complete(t.sid());
  assert.equal((await t.deliver(completed(t.sid()))).status, 200);
  assert.equal(t.status(), "refund_pending");
  const path = t.db.q("SELECT to_status FROM order_events WHERE order_id = ? AND to_status IS NOT NULL ORDER BY seq", t.id).map((e) => e.to_status);
  assert.deepEqual(path.slice(-2), ["paid_unfulfillable", "refund_pending"]);
  assert.ok(o);
});

test("second paid payment (old attempt) for an already paid order: order unchanged, one duplicate_payment refund", async () => {
  const t = await paidFlow();
  const s1 = t.sid();
  pay.lapse(s1);
  await t.call("POST", `/v1/orders/${t.id}/checkout`, { cookie: t.cookie });
  const s2 = t.sid(2);
  pay.complete(s2);
  await t.deliver(completed(s2));
  const before = t.db.q("SELECT status, payment_intent_id, captured_minor FROM orders WHERE id = ?", t.id)[0];
  // Attempt 1 is paid late (the provider allowed it before its expiry).
  pay.sessions.get(s1).status = "open";
  pay.complete(s1);
  assert.equal((await t.deliver(completed(s1))).status, 200);
  assert.equal((await t.deliver(completed(s1))).status, 200);
  assert.deepEqual({ ...t.db.q("SELECT status, payment_intent_id, captured_minor FROM orders WHERE id = ?", t.id)[0] }, { ...before });
  const refunds = t.db.q("SELECT reason, dedupe_key, state FROM refunds WHERE order_id = ?", t.id);
  assert.deepEqual(refunds.map((r) => ({ ...r })), [{ reason: "duplicate_payment", dedupe_key: `auto:pi_fake_${s1.slice(8)}`, state: "pending" }]);
  assert.equal(t.count("SELECT count(*) n FROM production_jobs WHERE order_id = ?"), 1);
});

test("after a claim: snapshot sealed, creation columns unchanged, further update raises", async () => {
  const t = await paidFlow();
  const creation = JSON.stringify(t.db.q("SELECT variant_id, total_minor, ship_to_json, master_sha256, terms_version, contact_email FROM order_snapshots WHERE order_id = ?", t.id));
  pay.complete(t.sid(), { tax: 215 });
  await t.deliver(completed(t.sid()));
  const s = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.id)[0];
  assert.ok(s.sealed_at);
  assert.equal(s.checkout_session_id, t.sid());
  assert.equal(s.payment_intent_id, `pi_fake_${t.sid().slice(8)}`);
  assert.equal(s.tax_included_minor, 215);
  assert.equal(s.amount_paid_minor, 1345);
  assert.equal(JSON.stringify(t.db.q("SELECT variant_id, total_minor, ship_to_json, master_sha256, terms_version, contact_email FROM order_snapshots WHERE order_id = ?", t.id)), creation);
  assert.throws(() => t.db.raw.prepare("UPDATE order_snapshots SET tax_included_minor = 0 WHERE order_id = ?").run(t.id), /snapshot_sealed/);
});

test("address typed on the hosted page differs: claim proceeds with an address_mismatch note; case and spacing do not count", async () => {
  const t = await paidFlow();
  pay.complete(t.sid(), { address: { line1: "musterstraße  1", line2: "", city: "BERLIN", postal_code: "10115", country: "DE" } });
  await t.deliver(completed(t.sid()));
  assert.equal(t.status(), "paid");
  assert.equal(t.count("SELECT count(*) n FROM order_events WHERE order_id = ? AND kind = 'note'"), 0);
  const t2 = await paidFlow();
  pay.complete(t2.sid(), { address: { line1: "Andere Straße 9", city: "Berlin", postal_code: "10115", country: "DE" } });
  await t2.deliver(completed(t2.sid()));
  assert.equal(t2.status(), "paid");
  const note = t2.db.q("SELECT detail_json FROM order_events WHERE order_id = ? AND kind = 'note'", t2.id);
  assert.deepEqual(note.map((x) => JSON.parse(x.detail_json)), [{ code: "address_mismatch" }]);
});

test("mode mismatch 400; too large 413; unconfigured 503; provider down 500 then a retry claims", async () => {
  const t = await paidFlow();
  pay.complete(t.sid());
  let r = await t.deliver(completed(t.sid()) && { ...completed(t.sid()), livemode: true });
  assert.deepEqual([r.status, r.json.error], [400, "mode_mismatch"]);
  const big = JSON.stringify({ ...completed(t.sid()), pad: "x".repeat(257 * 1024) });
  r = await t.deliver(null, { raw: big });
  assert.equal(r.status, 413);
  pay.script.retrieveSession = () => { throw new W.PaymentError("timeout"); };
  const evt = completed(t.sid());
  r = await t.deliver(evt);
  assert.deepEqual([r.status, r.json.error], [500, "storage_error"]);
  assert.equal(t.status(), "awaiting_payment");
  pay.script = {};
  r = await t.deliver(evt);
  assert.equal(r.status, 200);
  assert.equal(t.status(), "paid");
  const t2 = await paidFlow({ STRIPE_WEBHOOK_SECRET: undefined });
  r = await t2.deliver(completed("cs_x"));
  assert.equal(r.status, 503);
});

test("REFUNDS_ENABLED=0: refund and dispute types are stored as deferred; other types ignored; unknown session ignored", async () => {
  const t = await paidFlow({ REFUNDS_ENABLED: "0" });
  await t.deliver(eventFor("charge.dispute.created", "dp_1"));
  await t.deliver(eventFor("charge.refunded", "ch_1"));
  await t.deliver(eventFor("customer.created", "cus_1"));
  pay.sessions.set("cs_ghost", { ...pay.sessions.get(t.sid()), id: "cs_ghost", status: "complete", paymentStatus: "paid", paymentIntentId: "pi_ghost", metadata: {}, clientReferenceId: null });
  await t.deliver(completed("cs_ghost"));
  const rows = t.db.q("SELECT type, outcome FROM webhook_events").map((r) => `${r.type}:${r.outcome}`);
  assert.deepEqual(rows.sort(), ["charge.dispute.created:deferred", "charge.refunded:deferred", "checkout.session.completed:ignored", "customer.created:ignored"].sort());
  assert.equal(t.status(), "awaiting_payment");
});

test("refund and dispute objects the provider does not know are ignored with 200", async () => {
  const t = await paidFlow();
  assert.equal((await t.deliver(eventFor("charge.dispute.created", "dp_unknown"))).status, 200);
  assert.equal((await t.deliver(eventFor("refund.updated", "re_unknown"))).status, 200);
  const rows = t.db.q("SELECT type, outcome FROM webhook_events").map((r) => `${r.type}:${r.outcome}`);
  assert.deepEqual(rows.sort(), ["charge.dispute.created:ignored", "refund.updated:ignored"]);
});

test("logs for a full claim, a refund and a refusal carry no email, address or signature", async () => {
  const t = await paidFlow();
  pay.complete(t.sid(), { amount: 1, address: { line1: "Andere Straße 9", postal_code: "10115", country: "DE" } });
  const evt = completed(t.sid());
  const body = JSON.stringify(evt);
  const sig = sign(body);
  const logs = JSON.stringify(
    await captureLogs(async () => {
      await t.deliver(evt, { sig: sign(body, "wrong") });
      await t.deliver(evt, { sig });
    }),
  );
  for (const s of [t.email, "Musterstra", "Andere", "10115", sig.slice(-20), SECRET]) assert.ok(!logs.includes(s), s);
  assert.ok(logs.includes("alert_payment_unfulfillable"));
});
