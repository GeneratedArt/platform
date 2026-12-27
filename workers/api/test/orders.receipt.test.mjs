// REL-405 (#65): one receipt mail per paid order, durable receipt from the
// snapshot only, text download, template rules. Mail goes to an in-memory
// outbox through the order mail seam (the #33 adapter is not on this branch).

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { createHash } from "node:crypto";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, signWebhook, seedOrder, seedOrderableProof, ADDRESSES } from "./fixtures/commerce/builders.mjs";

import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let outbox;
let failNext;
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  outbox = [];
  failNext = 0;
  W.registerOrderMailer(async (m) => {
    if (failNext > 0) {
      failNext--;
      return { ok: false, code: "transport_down" };
    }
    // The #33 adapter dedupes by idempotency key; the outbox records every accepted send.
    outbox.push(m);
    return { ok: true };
  });
});

const receipts = () => outbox.filter((m) => m.template === "order_receipt");
const mailRow = (t) => t.db.q("SELECT * FROM order_mail WHERE order_id = ?", t.orderId)[0];

async function replayClaim(t, n) {
  const sid = t.db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ?", t.orderId)[0].session_id;
  for (let i = 0; i < n; i++) {
    const evt = JSON.stringify({ id: `evt_replay_${t.orderId}_${i}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
    const r = await t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } });
    assert.equal(r.status, 200);
  }
}

test("one paid claim sends exactly one order_receipt; three replays and two drains leave one", async () => {
  const t = await paidOrder();
  assert.equal(receipts().length, 1);
  assert.equal(mailRow(t).state, "sent");
  assert.equal(mailRow(t).idempotency_key, `receipt:${t.orderId}`);
  await replayClaim(t, 3);
  const later = Math.floor(Date.now() / 1000) + 120;
  await W.drainReceiptMail(t.env, later);
  await W.drainReceiptMail(t.env, later + 120);
  assert.equal(receipts().length, 1);
  const m = receipts()[0];
  assert.equal(m.to, t.email);
  assert.equal(m.idempotencyKey, `receipt:${t.orderId}`);
});

test("transport fails on the first attempt: the next minute tick sends it, once", async () => {
  failNext = 1;
  let t;
  const logs = await captureLogs(async () => { t = await paidOrder(); });
  assert.equal(receipts().length, 0);
  assert.equal(mailRow(t).state, "failed");
  assert.equal(mailRow(t).attempts, 1);
  assert.ok(logs.lines.some((l) => l.includes("receipt_mail_failed") && l.includes("transport_down")));
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(await W.drainReceiptMail(t.env, now), { busy: 1 }, "inside the 60 s lease");
  assert.deepEqual(await W.drainReceiptMail(t.env, now + 61), { sent: 1 });
  assert.deepEqual(await W.drainReceiptMail(t.env, now + 200), {});
  assert.equal(receipts().length, 1);
  assert.equal(mailRow(t).attempts, 2);
});

test("gives up after 5 attempts", async () => {
  failNext = 99;
  let t;
  await captureLogs(async () => {
    t = await paidOrder();
    let at = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 8; i++) await W.drainReceiptMail(t.env, (at += 61));
  });
  assert.equal(mailRow(t).attempts, 5);
  assert.equal(receipts().length, 0);
});

test("one receipt that cannot be built is recorded on its own row; the rest of the drain is still sent", async () => {
  W.registerOrderMailer(null);
  const bad = await paidOrder();
  // A second paid order in the same database, through the real routes.
  const proof = seedOrderableProof(bad.db, bad.account);
  const q = await bad.call("POST", "/v1/quotes", { cookie: bad.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  const o = await bad.call("POST", "/v1/orders", { cookie: bad.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "receipt-second-0123456789" } });
  assert.equal(o.status, 201, o.text);
  const good = { ...bad, orderId: o.json.order.id };
  const sid = bad.db.q("SELECT session_id s FROM checkout_attempts WHERE order_id = ?", good.orderId)[0].s;
  W.fakePayments().complete(sid);
  await deliver(good, "checkout.session.completed", sid);
  // Earliest first in the drain, and with an address that cannot be read.
  for (const { name } of bad.db.q("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'order_snapshots'")) bad.db.raw.exec(`DROP TRIGGER "${name}"`);
  bad.db.raw.prepare("UPDATE order_snapshots SET ship_to_json = '{' WHERE order_id = ?").run(bad.orderId);
  bad.db.raw.prepare("UPDATE orders SET paid_at = paid_at - 60 WHERE id = ?").run(bad.orderId);
  W.registerOrderMailer(async (m) => (outbox.push(m), { ok: true }));
  const r = await captureLogs(() => W.drainReceiptMail(bad.env));
  assert.deepEqual(r.result, { failed: 1, sent: 1 });
  assert.equal(mailRow(bad).state, "failed");
  assert.equal(mailRow(good).state, "sent");
});

test("no mailer registered: the receipt stays pending and is sent once one is", async () => {
  W.registerOrderMailer(null);
  const t = await paidOrder();
  assert.equal(mailRow(t).state, "pending");
  assert.deepEqual(await W.drainReceiptMail(t.env), {});
  W.registerOrderMailer(async (m) => (outbox.push(m), { ok: true }));
  assert.deepEqual(await W.drainReceiptMail(t.env), { sent: 1 });
  assert.equal(receipts().length, 1);
});

test("mail: fragment status link, no token in a query string, only its hash in D1, nothing leaks to logs", async () => {
  let t;
  const logs = await captureLogs(async () => { t = await paidOrder(); });
  const m = receipts()[0];
  assert.match(m.params.status_url, /^https:\/\/generatedart\.com\/orders\/view\/#t=[A-Za-z0-9_-]{43}$/);
  const tok = m.params.status_url.split("#t=")[1];
  const rendered = W.orderReceipt.render(m.params);
  for (const body of [rendered.text, rendered.html]) {
    assert.ok(body.includes(`/orders/view/#t=${tok}`));
    assert.ok(!/[?&]t=/.test(body));
  }
  const dump = JSON.stringify(t.db.q("SELECT * FROM order_links")) + JSON.stringify(t.db.q("SELECT * FROM order_mail"));
  assert.ok(!dump.includes(tok));
  assert.ok(dump.includes(createHash("sha256").update(tok).digest("hex")));
  assert.ok(!JSON.stringify(t.db.q("SELECT * FROM order_mail")).includes("@"));
  // The real token in no table at all, and in no analytics datapoint.
  for (const { name } of t.db.q("SELECT name FROM sqlite_master WHERE type = 'table'")) assert.ok(!JSON.stringify(t.db.q(`SELECT * FROM "${name}"`)).includes(tok), name);
  assert.ok(!JSON.stringify(W.mockDatapoints).includes(tok));
  const all = logs.lines.join("\n");
  for (const leak of [tok, t.email, createHash("sha256").update(tok).digest("hex")]) assert.ok(!all.includes(leak), leak);
});

test("receipt content: no artwork, style, piece, proof, card or certificate wording", async () => {
  const t = await paidOrder();
  const m = receipts()[0];
  const rendered = W.orderReceipt.render(m.params);
  const r = await t.call("GET", `/v1/orders/${t.orderId}/receipt?format=text`, { cookie: t.cookie, origin: null });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^text\/plain/);
  assert.equal(r.headers.get("content-disposition"), "attachment; filename=receipt.txt");
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const body of [rendered.text, rendered.html, r.text]) {
    const low = body.toLowerCase();
    for (const w of ["artwork", "style", "kept", "preview", "signal", "certificate", t.proof.pieceId, t.proof.proofId, t.account]) assert.ok(!low.includes(String(w).toLowerCase()), w);
    assert.match(body, /Any tax we are registered to collect is inside the total\./);
    assert.doesNotMatch(body, /tax included/i);
  }
  assert.ok(r.text.includes("(seller details pending)"));
  assert.ok(!r.text.includes(t.email));
});

test("tax on the text receipt: the amount the payment recorded, none charged, or the sentence of the terms", async () => {
  const t = await paidOrder();
  const rc = await W.buildReceipt(t.env, t.orderId);
  const says = (amount_minor) => W.receiptText({ ...rc, tax: { included: true, amount_minor } }).split("\n").filter((l) => /tax/i.test(l) && !/^Tax id/.test(l));
  assert.deepEqual(says(215), ["Tax inside the total: 2.15 EUR"]);
  assert.deepEqual(says(0), ["Tax: none charged"]);
  assert.deepEqual(says(null), ["Any tax we are registered to collect is inside the total."]);
});

test("JSON receipt follows the contract and is built from the snapshot, not the live catalogue", async () => {
  const t = await paidOrder({ env: { SELLER_LEGAL_NAME: "Synthetic Seller Ltd", SELLER_ADDRESS: "1 Test Street, Testville", SELLER_TAX_ID: "XX000000" } });
  const r1 = await t.call("GET", `/v1/orders/${t.orderId}/receipt`, { cookie: t.cookie, origin: null });
  assert.equal(r1.status, 200);
  const rc = r1.json.receipt;
  assert.deepEqual(Object.keys(rc).sort(), ["cancel_until", "items", "order", "payment", "printer_receives", "seller", "ship_to", "shipping", "tax", "total"]);
  assert.deepEqual(rc.printer_receives, ["image file", "print size", "name", "delivery address"]);
  assert.equal(rc.tax.included, true);
  assert.equal(rc.seller.name, "Synthetic Seller Ltd");
  assert.deepEqual(Object.keys(rc.ship_to).sort(), ["city", "country", "name", "postal_code"]);
  assert.equal(rc.total.amount_minor, rc.items[0].amount_minor + rc.shipping.amount_minor);
  assert.ok(rc.cancel_until > rc.order.paid_at);
  // Change every synthetic catalogue price: the receipt does not move.
  t.db.raw.prepare("UPDATE variants SET unit_amount_minor = unit_amount_minor + 5000").run();
  t.db.raw.prepare("UPDATE shipping_rates SET amount_minor = amount_minor + 700").run();
  const r2 = await t.call("GET", `/v1/orders/${t.orderId}/receipt`, { cookie: t.cookie, origin: null });
  assert.deepEqual(r2.json, r1.json);
});

test("receipt for an unpaid order is 409 receipt_unavailable", async () => {
  const t = await paidOrder();
  const { orderId } = await seedOrder(t.db, t.account);
  const r = await t.call("GET", `/v1/orders/${orderId}/receipt`, { cookie: t.cookie, origin: null });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "receipt_unavailable");
  assert.equal(await W.sendReceiptMail(t.env, orderId), "not_paid");
});

test("template: closed params; a status URL with a query token is refused; no artwork-shaped param names", () => {
  const ok = { order_number: "GA-1", item_name: "Print", size_label: "30 x 40 cm", item_minor: 100, shipping_minor: 10, total_minor: 110, currency: "eur", ship_name: "A", ship_city: "B", ship_postal_code: "1", ship_country: "DE", cancel_until: null, status_url: "https://generatedart.com/orders/view/#t=x", terms_url: "https://generatedart.com/terms/" };
  W.orderReceipt.validate(ok);
  assert.throws(() => W.orderReceipt.validate({ ...ok, style_name: "x" }), /unknown_param/);
  assert.throws(() => W.orderReceipt.validate({ ...ok, status_url: "https://generatedart.com/orders/view/?t=x" }), /bad_param/);
  assert.throws(() => W.orderReceipt.validate({ ...ok, total_minor: "110" }), /bad_param/);
  // The REL-110 (#33) registry's forbidden name patterns.
  const forbidden = [/recipe/i, /point/i, /sample/i, /signal/i, /window/i, /start/i, /end_?at/i, /device/i, /provider/i, /style/i, /preview/i, /kept/i, /piece/i, /image/i, /png/i, /hr$|heart/i, /sleep/i, /workout/i, /value/i, /unit/i];
  for (const k of W.orderReceipt.paramKeys) for (const re of forbidden) assert.ok(!re.test(k), `${k} ~ ${re}`);
});
