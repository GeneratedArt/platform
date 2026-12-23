// REL-409 (#89), #77, from the review of #352: what deleting ONE piece does to an order of several prints.
// Every order row names only its first print's piece (orders.piece_id); the
// deletion code has to read the order's lines.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { captureLogs, makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { caller, loadModule } from "./helpers/app.mjs";
import { KVShim } from "./helpers/d1.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import { ADDRESSES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, loadCommerceWorker, seedOrderableProof, signWebhook } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const O = await loadModule("src/account/orderParticipant.ts", "rv-order-participant");
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
let pay, sup;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
});
let k = 0;
async function twoPrints() {
  const db = commerceDb(), bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", CART_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY,
    PUBLIC_API_BASE: "https://api.example.test", ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60",
    PIECE_KEY_V1: randomBytes(32).toString("base64"), ALERT_MOCK: "1", ANALYTICS_MOCK: "1",
  });
  const account = seedMember(db, `rv${++k}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const mk = async (text) => {
    const b = new TextEncoder().encode(text);
    const p = seedOrderableProof(db, account, { masterSha: sha256hex(b) });
    await bucket.put(db.q("SELECT master_key k FROM proofs WHERE id = ?", p.proofId)[0].k, b, { httpMetadata: { contentType: "image/png" } });
    return p;
  };
  const a = await mk("\x89PNG synthetic A"), b = await mk("\x89PNG synthetic B");
  const items = [a, b].map((p) => ({ proof_id: p.proofId, quantity: 1 }));
  for (const i of items) await call("PUT", `/v1/cart/items/${i.proof_id}`, { cookie, body: { quantity: 1 } });
  env.RATE_LIMIT = new KVShim();
  const q = await quiet(() => call("POST", "/v1/quotes", { cookie, body: { items, ship_to: ADDRESSES.DE } }));
  const o = await quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `rv-${k}-0123456789abcdef` } }));
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = db.q("SELECT session_id s FROM checkout_attempts")[0].s;
  const payNow = async () => {
    pay.complete(sid);
    const evt = JSON.stringify({ id: `evt_rv_${k}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
    return quiet(() => call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  };
  const status = () => db.q("SELECT status s FROM orders")[0].s;
  const del = (p) => quiet(() => call("DELETE", `/v1/pieces/${p.pieceId}`, { cookie }));
  const retention = (at) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(env, at));
  return { db, bucket, env, account, a, b, orderId, sid, payNow, status, del, retention };
}

for (const which of ["a", "b"]) {
  test(`${which === "a" ? "" : ""}unpaid order of two prints: deleting piece ${which} closes the checkout first`, async () => {
    const t = await twoPrints();
    const effect = await O.orderEffectOfPiece(t.env, t.account, t[which].pieceId);
    const r = await t.del(t[which]);
    const before = t.status();
    await t.payNow(); // the payment page the buyer still has open
    assert.equal(effect.unpaid_checkout, true, "the piece page names the open checkout");
    assert.equal(before, "cancelled", "the order is cancelled with the piece");
  });

  test(`${which === "a" ? "" : ""}finished order of two prints: the print file of deleted piece ${which} goes after the reprint window`, async () => {
    const t = await twoPrints();
    await t.payNow();
    assert.equal(t.status(), "paid");
    const r = await t.del(t[which]); // copies both files to masters/ordered/, then deletes the piece
    const effect = await O.orderEffectOfPiece(t.env, t.account, t[which].pieceId);
    const line = t.db.q("SELECT ordered_master_key k FROM order_lines WHERE piece_id = ?", t[which].pieceId)[0].k;
    assert.ok(await t.bucket.head(line), "the ordered file was secured");
    const job = t.db.q("SELECT id FROM production_jobs")[0].id;
    const hold = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
    const tick = (at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job }, at));
    await tick(hold + 1);
    sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "delivered");
    await tick(hold + 99);
    assert.equal(t.status(), "delivered");
    await t.retention(now() + 400 * DAY);
    const left = await t.bucket.head(line);
    assert.deepEqual(effect.kept, ["snapshot", "ordered_master"], "the page says what the paid order keeps");
    assert.equal(left, null, "the print file of a deleted piece is deleted after the window");
  });
}

test("deleting one piece leaves the print file of the other; the folder goes once both are gone, and the ledger names each once", async () => {
  const t = await twoPrints();
  await t.payNow();
  await t.del(t.b);
  const key = (p) => t.db.q("SELECT ordered_master_key k FROM order_lines WHERE piece_id = ?", p.pieceId)[0].k;
  const job = t.db.q("SELECT id FROM production_jobs")[0].id, hold = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  const tick = (at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job }, at));
  await tick(hold + 1);
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "delivered");
  await tick(hold + 99);
  const ledger = () => t.db.q("SELECT subject_id s FROM deletion_ledger WHERE subject_kind = 'r2_object' AND subject_id LIKE 'masters/ordered/%' ORDER BY rowid").map((r) => r.s);
  for (let i = 0; i < 2; i++) await t.retention(now() + 400 * DAY);
  assert.equal(await t.bucket.head(key(t.b)), null);
  assert.ok(await t.bucket.head(key(t.a)), "the buyer still has this piece");
  assert.deepEqual(ledger(), [key(t.b)]);
  t.db.raw.prepare("DELETE FROM pieces WHERE id = ?").run(t.a.pieceId); // the session has expired by now
  await t.retention(now() + 400 * DAY);
  assert.equal(await t.bucket.head(key(t.a)), null);
  assert.deepEqual(ledger(), [key(t.b), `masters/ordered/${t.orderId}/`]);
});

test("an order written without lines, as the Worker before the cart does, gets its line from the database", async () => {
  const t = await twoPrints();
  const cols = (table, drop) => t.db.q(`SELECT name FROM pragma_table_info('${table}')`).map((c) => c.name).filter((c) => !drop.includes(c));
  const id = `ord_${"5".repeat(32)}`;
  const o = cols("orders", ["id", "public_number", "quote_id", "client_idempotency_key", "status", "version"]).join(", "), s = cols("order_snapshots", ["order_id"]).join(", ");
  t.db.raw.exec(`INSERT INTO quotes SELECT ${cols("quotes", []).map((c) => (c === "id" ? "'qt_old'" : c)).join(", ")} FROM quotes LIMIT 1`);
  t.db.raw.exec(`INSERT INTO orders (id, public_number, quote_id, client_idempotency_key, status, version, ${o}) SELECT '${id}', 'GA-OLD', 'qt_old', 'old-worker', 'awaiting_payment', 0, ${o} FROM orders WHERE id = '${t.orderId}'`);
  t.db.raw.exec(`INSERT INTO order_snapshots (order_id, ${s}) SELECT '${id}', ${s} FROM order_snapshots WHERE order_id = '${t.orderId}'`);
  const lines = t.db.q("SELECT l.id, l.quantity q, l.unit_amount_minor u, l.piece_id = o.piece_id p, l.ordered_master_key = s.ordered_master_key k FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN order_snapshots s ON s.order_id = o.id WHERE o.id = ?", id);
  assert.deepEqual(lines.map((l) => ({ ...l })), [{ id: `ol_${"5".repeat(32)}_1`, q: 1, u: t.db.q("SELECT item_minor i FROM order_snapshots LIMIT 1")[0].i, p: 1, k: 1 }]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_lines WHERE order_id = ?", t.orderId)[0].n, 2, "an order with lines gets no extra one");
});
