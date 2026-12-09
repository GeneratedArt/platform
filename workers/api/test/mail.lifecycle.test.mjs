// Order mail lifecycle through the real REL-110 (#33) adapter and registry:
// receipt, shipped and cancellation (REL-406 #66) for two consumers in one
// database. Mock mail transport, fake payments, mock supplier; synthetic
// example.test addresses only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { createHmac } from "node:crypto";
import { captureLogs, seedMember, seedSession } from "./helpers/env.mjs";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker, seedOrderableProof, signWebhook, MASTER_BYTES, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { sha256hex } from "./fixtures/commerce/r2.mjs";

const W = await loadCommerceWorker();
const T = await loadModule("src/mail/templates/registry.ts", "mail-registry-lifecycle");
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const MAIL = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", MAIL_WEBHOOK_SECRET: "w".repeat(40) };
const nowS = () => Math.floor(Date.now() / 1000);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const outbox = (t, template, to) =>
  t.db.raw.prepare("SELECT to_address FROM mail_mock_outbox WHERE template = ?" + (to ? " AND to_address = ?" : "")).all(...[template, to].filter(Boolean));
const ledger = (t, key) => t.db.raw.prepare("SELECT status FROM mail_messages WHERE idempotency_key = ?").all(key);
const holdUntil = (t, jobId) => t.db.raw.prepare("SELECT hold_until FROM job_fulfilment WHERE job_id = ?").get(jobId).hold_until;
const cx = (t, orderId) => t.db.raw.prepare("SELECT state, mail_state, mail_attempts FROM order_cancellations WHERE order_id = ?").get(orderId);
let keyN = 0;
const cancel = (t, who, key = `lc-${++keyN}-0123456789abcdef`) =>
  quiet(() => t.call("POST", `/v1/orders/${who.orderId}/cancel`, { cookie: who.cookie, headers: { "Idempotency-Key": key }, body: { reason_code: "changed_mind" } }));

// A second member in the same database, through the same real flow as
// paidOrder (quote → order → fake payment → signed webhook).
let secondN = 0;
async function secondConsumer(t) {
  const email = `second${++secondN}@example.test`;
  const account = seedMember(t.db, email);
  const s = seedSession(t.db, account);
  // S05's real proofs table refuses an update after approval, so the hash is
  // given at insert; builders without that option get it written afterwards.
  const sha = sha256hex(MASTER_BYTES);
  const proof = seedOrderableProof(t.db, account, { masterSha: sha });
  if (t.db.raw.prepare("SELECT master_sha256 AS h FROM proofs WHERE id = ?").get(proof.proofId).h !== sha) {
    t.db.raw.prepare("UPDATE master_renders SET sha256 = ? WHERE id = ?").run(sha, proof.masterId);
    t.db.raw.prepare("UPDATE proofs SET master_sha256 = ? WHERE id = ?").run(sha, proof.proofId);
  }
  const q = await t.call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  assert.equal(q.status, 201, q.text);
  const o = await t.call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `second-${secondN}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = t.db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ?").get(orderId).session_id;
  W.fakePayments().complete(sid);
  const evt = JSON.stringify({ id: `evt_second_${secondN}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
  const w = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  assert.equal(w.status, 200, w.text);
  const jobId = t.db.raw.prepare("SELECT id FROM production_jobs WHERE order_id = ?").get(orderId).id;
  return { email, account, cookie: s.cookie, orderId, jobId };
}

const hardBounce = async (t, key) => {
  const msg = t.db.raw.prepare("SELECT provider_message_id AS id FROM mail_messages WHERE idempotency_key = ?").get(key);
  assert.ok(msg?.id, "the mock transport recorded a provider message id");
  const body = JSON.stringify({ events: [{ id: `ev_hard_${key}`, type: "bounced", message_id: msg.id, bounce: "hard" }] });
  const ts = nowS();
  const sig = createHmac("sha256", MAIL.MAIL_WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
  const r = await quiet(() => t.call("POST", "/v1/webhooks/mail/mock", { origin: null, body, headers: { "x-ga-mail-signature": `t=${ts},v1=${sig}` } }));
  assert.equal(r.status, 200, r.text);
};

test("registry: receipt, shipped and cancellation are registered with closed params", () => {
  for (const name of ["order_receipt", "order_shipped", "order_cancelled"]) assert.ok(T.TEMPLATES[name], `${name} registered`);
  const p = { order_number: "GA-7K2QX9AB01", refund_minor: 4500, currency: "EUR", status_url: "https://generatedart.com/orders/view/#t=abc" };
  assert.match(T.renderTemplate("order_cancelled", p).rendered.subject, /GA-7K2QX9AB01 cancelled/);
  assert.throws(() => T.renderTemplate("order_cancelled", { ...p, address: "x" }), /unknown_param/);
  assert.throws(() => T.renderTemplate("order_cancelled", { ...p, status_url: "https://generatedart.com/orders/view/?t=abc" }), /status_url/);
});

test("two consumers: receipt, shipped and cancellation each reach only their own address, exactly once", async () => {
  const a = await paidOrder({ env: MAIL });
  const b = await secondConsumer(a);
  assert.deepEqual(outbox(a, "order_receipt").map((r) => r.to_address).sort(), [a.email, b.email].sort(), "one receipt each");

  // A ships: submitted after the hold, then the supplier reports a shipment.
  const P = { order_id: a.orderId, job_id: a.jobId };
  const t0 = holdUntil(a, a.jobId) + 1;
  await quiet(() => W.tick(a.env, P, t0));
  const soid = a.db.raw.prepare("SELECT supplier_order_id s FROM production_jobs WHERE id = ?").get(a.jobId).s;
  sup.advance(soid, "shipped", { id: "shp_lc" });
  await quiet(() => W.tick(a.env, P, t0 + 3600));
  await quiet(() => W.tick(a.env, P, t0 + 3700));
  assert.deepEqual(outbox(a, "order_shipped").map((r) => r.to_address), [a.email], "one shipped mail, to A only");
  assert.equal(ledger(a, `shipped:${a.orderId}:shp_lc`).length, 1);

  // B cancels during the hold: one order_cancelled, to B only.
  const key = `lc-b-${++keyN}-0123456789abcdef`;
  const r = await cancel(a, b, key);
  assert.equal(r.status, 200, r.text);
  assert.equal((await cancel(a, b, key)).status, 200, "same key replays");
  for (let i = 1; i <= 3; i++) await quiet(() => W.settleOpenCancellations(a.env, nowS() + 300 * i));
  assert.deepEqual(outbox(a, "order_cancelled").map((x) => x.to_address), [b.email], "one cancellation, to B only");
  assert.deepEqual(ledger(a, `cancelled:${b.orderId}`).map((x) => x.status), ["sent"]);
  assert.equal(cx(a, b.orderId).mail_state, "sent");
  assert.equal(outbox(a, "order_cancelled", a.email).length, 0, "A got no cancellation");
});

test("cancellation: a failed send is retried by the settle job under the same key and delivered once", async () => {
  const t = await paidOrder({ env: { ...MAIL, MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.com" } });
  const r = await cancel(t, t);
  assert.equal(r.status, 200, r.text);
  assert.equal(cx(t, t.orderId).mail_state, "failed");
  assert.equal(outbox(t, "order_cancelled").length, 0);
  t.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = "example.test";
  // Duplicate dispatch: three settle runs at once, then more later.
  await quiet(() => Promise.all([1, 2, 3].map(() => W.settleOpenCancellations(t.env, nowS() + 300))));
  for (let i = 2; i <= 4; i++) await quiet(() => W.settleOpenCancellations(t.env, nowS() + 300 * i));
  assert.equal(outbox(t, "order_cancelled").length, 1, "delivered once");
  assert.deepEqual(ledger(t, `cancelled:${t.orderId}`).map((x) => x.status), ["sent"], "one ledger row");
  assert.equal(cx(t, t.orderId).mail_state, "sent");
});

test("suppressed address: A's cancellation is never sent, retries stop at the cap; B in the same database is unaffected", async () => {
  const a = await paidOrder({ env: MAIL });
  const b = await secondConsumer(a);
  await hardBounce(a, `receipt:${a.orderId}`);
  assert.equal((await cancel(a, a)).status, 200);
  assert.equal((await cancel(a, b)).status, 200);
  for (let i = 1; i <= 8; i++) await quiet(() => W.settleOpenCancellations(a.env, nowS() + 300 * i));
  assert.deepEqual(outbox(a, "order_cancelled").map((x) => x.to_address), [b.email], "only B is mailed");
  const ca = cx(a, a.orderId);
  assert.equal(ca.state, "confirmed", "the cancellation itself is unaffected by mail");
  assert.notEqual(ca.mail_state, "sent");
  assert.ok(ca.mail_attempts <= 5, `attempts capped (${ca.mail_attempts})`);
  assert.deepEqual(ledger(a, `cancelled:${a.orderId}`).map((x) => x.status), ["suppressed"], "one suppressed ledger row, never sent");
  assert.equal(cx(a, b.orderId).mail_state, "sent");
});
