// REL-409 (#89): several approved prints in one quote, one payment and one
// supplier order. Fake payments, mock supplier, synthetic prices and pieces.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { captureLogs, makeEnv, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { caller } from "./helpers/app.mjs";
import { KVShim, consumerMigrationsDir } from "./helpers/d1.mjs";
import { checkCommerce } from "./leak/commerce.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import {
  ADDRESSES, CATALOG, TOKEN_KEY, VARIANT_ID, WEBHOOK_SECRET, commerceDb, driveTo, loadCommerceWorker, paidOrder, seedOrder, seedOrderableProof, signWebhook,
} from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const BIG = "var_giclee_45x60";
const [ONE] = CATALOG.variants;
const UNIT = ONE.unit_amount_minor;
const TWO = {
  ...CATALOG,
  variants: [ONE, { ...ONE, id: BIG, sku: "GA-PRINT-GICLEE-45X60", name: "45 × 60 cm, unframed", master_px_w: 5400, master_px_h: 7200, sheet_w_mm: 450, sheet_h_mm: 600, unit_amount_minor: 2468, sort: 1 }],
  variant_regions: [
    ...CATALOG.variant_regions,
    { variant_id: BIG, region: "EU", supplier: "mock", supplier_sku: "SYN-GICLEE-45X60-EU", size_label: "45 × 60 cm", available: 1 },
  ],
  shipping_rates: [...CATALOG.shipping_rates, { id: "rate_big_de", variant_id: BIG, country: "DE", method: "tracked", amount_minor: 555, currency: "EUR", tracked: 1, delivery_days_min: 4, delivery_days_max: 8, active: 1 }],
};
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const OPS = "ops-token-0123456789abcdef0123456789abcdef";
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  sup.skus["SYN-GICLEE-45X60-EU"] = { ...sup.skus["SYN-GICLEE-30X40-EU"] };
  W.resetMockSupplier(sup);
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});

let n = 0;
async function shop(vars = {}) {
  const db = commerceDb({ catalog: TWO });
  const bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", CART_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY,
    PUBLIC_API_BASE: "https://api.example.test", OPS_ACTION_TOKEN: OPS, ...vars,
  });
  const account = seedMember(db, `cart${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const bytes = {}; // sha -> file
  const proof = (variantId = VARIANT_ID, over = {}) => {
    const b = new TextEncoder().encode(`\x89PNG synthetic print ${Object.keys(bytes).length}`);
    const sha = sha256hex(b);
    bytes[sha] = b;
    return seedOrderableProof(db, account, { variantId, masterSha: sha, ...over }).proofId;
  };
  const t = {
    db, env, bucket, account, cookie, call, proof, bytes,
    put: (p, quantity, extra = {}) => call("PUT", `/v1/cart/items/${p}`, { cookie, body: { quantity, ...extra } }),
    cart: () => call("GET", "/v1/cart", { cookie }),
    quote: (items, ship = ADDRESSES.DE, o = {}) => (env.RATE_LIMIT = new KVShim()) && quiet(() => call("POST", "/v1/quotes", { cookie, body: { items, ship_to: ship }, ...o })),
    order: (quoteId, key = `cart-${++n}-0123456789abcdef`, extra = {}) => quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: quoteId, ...extra }, headers: { "Idempotency-Key": key } })),
    lines: (orderId) => db.q("SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no", orderId),
    count: (table) => db.q(`SELECT COUNT(*) n FROM ${table}`)[0].n,
  };
  return t;
}
/** Two prints in the cart (1 of the first, 2 of the second), ordered; unpaid. */
async function ordered(vars) {
  const t = await shop(vars);
  const [a, b] = [t.proof(), t.proof(BIG)];
  await t.put(a, 1);
  await t.put(b, 2);
  const items = [{ proof_id: a, quantity: 1 }, { proof_id: b, quantity: 2 }];
  const q = await t.quote(items);
  assert.equal(q.status, 201, q.text);
  const o = await t.order(q.json.quote.id);
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = t.db.q("SELECT session_id s FROM checkout_attempts WHERE order_id = ?", orderId)[0].s;
  const webhook = (id = "evt_1") => {
    const evt = JSON.stringify({ id, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
    return quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  };
  for (const l of t.lines(orderId)) await t.bucket.put(l.ordered_master_key, t.bytes[l.master_sha256], { httpMetadata: { contentType: "image/png" } });
  return { ...t, a, b, items, quote: q.json.quote, orderId, sid, webhook };
}
async function paid(vars) {
  const t = await ordered(vars);
  pay.complete(t.sid);
  await t.webhook();
  const job = t.db.q("SELECT * FROM production_jobs WHERE order_id = ?", t.orderId)[0];
  const ops = (action, params = {}, key = `ops-${++n}-0123456789abcdef`) =>
    quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, body: { action, params, reason: "synthetic test action", idempotency_key: key, operator: "ops-test" }, headers: { Authorization: `Bearer ${OPS}` } }));
  return { ...t, job, ops, tick: (jobId = job.id, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: jobId }, at ?? t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", jobId)[0].h + 1)) };
}
const status = (t) => t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status;

// ── cart ───────────────────────────────────────────────────────────────────
test("cart: off by default (404, items refused); on, it holds proofs and quantities, priced from the catalogue", async () => {
  const off = await shop({ CART_ENABLED: "true" });
  const p = off.proof();
  for (const r of [await off.cart(), await off.put(p, 1), await off.call("DELETE", `/v1/cart/items/${p}`, { cookie: off.cookie })]) assert.equal(r.status, 404);
  const refused = await off.quote([{ proof_id: p, quantity: 1 }]);
  assert.deepEqual([refused.status, refused.json.error, refused.json.field], [400, "unknown_field", "items"]);

  const t = await shop();
  assert.equal((await t.call("GET", "/v1/cart")).status, 401);
  assert.deepEqual((await t.cart()).json.items, []);
  const [a, b] = [t.proof(), t.proof(BIG)];
  await t.put(a, 1);
  await t.put(b, 2);
  const r = await t.put(a, 3);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(r.json.items.map((i) => [i.proof_id, i.quantity, i.variant_id, i.unit_amount, i.currency, i.available]), [[a, 3, VARIANT_ID, UNIT, "EUR", true], [b, 2, BIG, 2468, "EUR", true]]);
  t.db.raw.exec(`UPDATE variants SET unit_amount_minor = 3000 WHERE id = '${BIG}'`);
  assert.equal((await t.cart()).json.items[1].unit_amount, 3000, "the price is read, not stored");
  assert.equal((await t.call("DELETE", `/v1/cart/items/${a}`, { cookie: t.cookie })).status, 204);
  assert.equal((await t.call("DELETE", `/v1/cart/items/${a}`, { cookie: t.cookie })).status, 404);
  assert.deepEqual((await t.cart()).json.items.map((i) => i.proof_id), [b]);
  t.db.raw.exec("UPDATE pieces SET status = 'deleting' WHERE id = (SELECT piece_id FROM proofs WHERE id = '" + b + "')");
  assert.deepEqual((await t.cart()).json.items, [], "a deleted piece leaves the cart");
});

test("cart: refusals change nothing (price, size, quantity 6, sample, not approved, another account's, 11th line, other origin)", async () => {
  const t = await shop();
  const p = t.proof();
  await t.put(p, 1);
  const cases = [
    [await t.put(p, 2, { unit_amount: 1 }), 422, "unknown_field"],
    [await t.put(p, 2, { variant_id: BIG }), 422, "unknown_field"],
    ...(await Promise.all([6, 0, 1.5, "2", null].map(async (q) => [await t.put(p, q), 422, "invalid_quantity"]))),
    [await t.put(t.proof(VARIANT_ID, { sample: true }), 1), 409, "sample_not_orderable"],
    [await t.put(t.proof(VARIANT_ID, { approved: false }), 1), 409, "proof_not_approved"],
    [await t.put(seedOrderableProof(t.db, seedAccount(t.db)).proofId, 1), 404, "proof_not_found"],
    [await t.put("pf_none", 1), 404, "proof_not_found"],
  ];
  for (const [r, s, e] of cases) assert.deepEqual([r.status, r.json.error], [s, e], r.text);
  assert.equal((await t.call("PUT", `/v1/cart/items/${p}`, { cookie: t.cookie, origin: "https://evil.example", body: { quantity: 2 } })).status, 403);
  assert.deepEqual(t.db.q("SELECT proof_id, quantity FROM cart_items").map((r) => ({ ...r })), [{ proof_id: p, quantity: 1 }]);

  for (let i = 0; i < 9; i++) assert.equal((await t.put(t.proof(), 1)).status, 200);
  const full = await t.put(t.proof(), 1);
  assert.deepEqual([full.status, full.json.error], [422, "cart_full"]);
  assert.equal((await t.put(p, 5)).status, 200, "a line already there can still change");
  t.db.raw.exec("UPDATE variant_regions SET available = 0");
  const gone = await t.put(p, 1);
  assert.deepEqual([gone.status, gone.json.error], [409, "variant_unavailable"]);
  assert.equal((await t.cart()).json.items[0].available, false);
});

// ── quote ──────────────────────────────────────────────────────────────────
test("quote: lines, one shipping charge (the dearest line's), the slowest delivery; the supplier is asked for the whole parcel", async () => {
  const t = await shop();
  const [a, b] = [t.proof(), t.proof(BIG)];
  const r = await t.quote([{ proof_id: a, quantity: 1 }, { proof_id: b, quantity: 2 }]);
  assert.equal(r.status, 201, r.text);
  const q = r.json.quote;
  assert.deepEqual(q.lines.map((l) => [l.line_no, l.proof_id, l.quantity, l.unit_minor, l.variant.id]), [[1, a, 1, UNIT, VARIANT_ID], [2, b, 2, 2468, BIG]]);
  assert.deepEqual([q.item.amount_minor, q.shipping.amount_minor, q.total.amount_minor], [UNIT + 2 * 2468, 555, UNIT + 2 * 2468 + 555]);
  assert.equal(q.shipping.delivery_days.max, Math.max(8, CATALOG.shipping_rates.find((x) => x.country === "DE").delivery_days_max));
  assert.match(q.cart_hash, /^[0-9a-f]{64}$/);
  const asked = sup.calls.find((c) => c.op === "quote").input;
  assert.deepEqual([asked.sku, asked.copies, asked.more_items], ["SYN-GICLEE-30X40-EU", 1, [{ sku: "SYN-GICLEE-45X60-EU", copies: 2 }]]);
  // One proof the old way: no cart hash, one line, and no quantity can be sent.
  const one = await quiet(() => t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { proof_id: a, ship_to: ADDRESSES.DE } }));
  assert.deepEqual([one.json.quote.cart_hash, one.json.quote.lines.length, one.json.quote.total.amount_minor], [undefined, 1, UNIT + 111]);
});

test("quote: fails closed, naming the line; bad bodies are 422; one key is one quote", async () => {
  const t = await shop();
  const [a, b] = [t.proof(), t.proof(BIG)];
  const items = [{ proof_id: a, quantity: 1 }, { proof_id: b, quantity: 1 }];
  const line2 = (r, reason, over = b) => assert.deepEqual([r.status, r.json.error, r.json.reason, r.json.proof_id], [409, "unquotable_item", reason, over], r.text);
  const raw = t.proof(BIG, { approved: false });
  line2(await t.quote([items[0], { proof_id: raw, quantity: 1 }]), "proof_not_approved", raw);
  sup.skus["SYN-GICLEE-45X60-EU"] = { ...sup.skus["SYN-GICLEE-45X60-EU"], exists: false };
  line2(await t.quote(items), "variant_unavailable");
  sup.skus["SYN-GICLEE-45X60-EU"] = { ...sup.skus["SYN-GICLEE-30X40-EU"] };
  // No table rate for one of them and no supplier answer: no quote at all.
  t.db.raw.exec("DELETE FROM shipping_rates WHERE id = 'rate_big_de'");
  t.db.raw.exec(`INSERT INTO shipping_rates SELECT 'rate_big_gb', '${BIG}', 'GB', method, amount_minor, currency, tracked, delivery_days_min, delivery_days_max, active FROM shipping_rates WHERE country = 'DE' LIMIT 1`);
  sup.script.quote = () => { throw new W.SupplierError("unavailable"); };
  const none = await t.quote(items);
  assert.deepEqual([none.status, none.json.error, none.json.reason, none.json.proof_id], [409, "unquotable_item", "no_shipping_rate", undefined]);
  assert.equal(t.count("quotes"), 0);
  delete sup.script.quote;

  for (const bad of [[], "x", [{ proof_id: a, quantity: 6 }], [{ proof_id: a, quantity: 1, unit_minor: 1 }], [{ proof_id: a, quantity: 1, variant_id: BIG }], [items[0], items[0]], Array(11).fill(items[0]), [null]]) {
    assert.equal((await t.quote(bad)).status, 422, JSON.stringify(bad));
  }
  assert.equal((await quiet(() => t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { items, ship_to: ADDRESSES.DE, total: 1 } }))).status, 422);
  const headers = { "Idempotency-Key": "quote-key-0123456789abcdef" };
  const first = await t.quote(items, ADDRESSES.DE, { headers });
  assert.equal(first.status, 201, first.text);
  const again = await t.quote([...items].reverse(), ADDRESSES.DE, { headers });
  assert.deepEqual([again.status, again.json.quote.id], [200, first.json.quote.id]);
  assert.equal((await t.quote([items[0], { proof_id: b, quantity: 2 }], ADDRESSES.DE, { headers })).json.error, "idempotency_conflict");
});

// ── order ──────────────────────────────────────────────────────────────────
test("two prints (1 and 2): one order, one session for the quoted total, then one job and one supplier order with two items", async () => {
  const t = await ordered();
  assert.equal(t.count("orders"), 1);
  assert.equal(t.count("cart_items"), 0, "emptied with the order");
  const [l1, l2] = t.lines(t.orderId);
  assert.deepEqual([l1.proof_id, l1.quantity, l1.unit_amount_minor, l2.proof_id, l2.quantity, l2.unit_amount_minor], [t.a, 1, UNIT, t.b, 2, 2468]);
  assert.equal(pay.count("createCheckoutSession"), 1);
  const req = pay.calls.find((c) => c.op === "createCheckoutSession").input;
  const { unitAmountMinor, quantity, moreItems, shippingAmountMinor } = req;
  assert.equal(unitAmountMinor * (quantity ?? 1) + moreItems.reduce((s, i) => s + i.unitAmountMinor * i.quantity, 0) + shippingAmountMinor, t.quote.total.amount_minor);
  assert.deepEqual(moreItems.map((i) => Object.keys(i).sort()), [["productName", "quantity", "taxCode", "unitAmountMinor"]]);
  const text = JSON.stringify(req);
  for (const id of [t.a, t.b, l1.piece_id, l2.piece_id]) assert.ok(!text.includes(id), "no proof or piece id reaches the provider");

  pay.complete(t.sid);
  await Promise.all([t.webhook("evt_1"), t.webhook("evt_1"), t.webhook("evt_2")]);
  await t.webhook("evt_3");
  assert.equal(status(t), "paid");
  assert.deepEqual([t.count("production_jobs"), t.count("production_job_lines")], [1, 2]);
  const job = t.db.q("SELECT * FROM production_jobs")[0];
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job.id }, t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h + 1));
  const creates = sup.calls.filter((c) => c.op === "createOrder");
  assert.equal(creates.length, 1);
  const p = creates[0].input.payload;
  assert.deepEqual([p.sku, p.copies, p.more_items.map((i) => [i.sku, i.copies])], ["SYN-GICLEE-30X40-EU", 1, [["SYN-GICLEE-45X60-EU", 2]]]);
  // Leak scan of both captures: only listed keys, no URL to the provider, no id or kept number in a supplier URL.
  const leak = (payment = pay.calls, calls = sup.calls) => checkCommerce({ payment, supplier: { calls }, mail: [] }, { sitePrefixes: ["https://generatedart.com/"], apiPrefixes: ["https://api.example.test/"] });
  assert.deepEqual([leak().problems, leak().findings], [[], []]);
  const withTitle = structuredClone(sup.calls);
  withTitle.find((c) => c.op === "createOrder").input.payload.more_items[0].title = "x";
  assert.deepEqual(leak(undefined, withTitle).problems.map((x) => x.problem), ["item_keys"]);
  const paidFor = structuredClone(pay.calls);
  paidFor.find((c) => c.op === "createCheckoutSession").input.moreItems[0].image = "https://generatedart.com/x.png";
  assert.deepEqual(leak(paidFor).problems.map((x) => x.problem).sort(), ["item_keys", "url_outside_return_urls"]);
  // Each address serves its own print, and nothing once the job is closed.
  const file = (u) => t.call("GET", new URL(u).pathname, { origin: null });
  for (const [url, l] of [[p.asset_url, l1], [p.more_items[0].asset_url, l2]]) {
    const r = await file(url);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.text, new TextDecoder().decode(t.bytes[l.master_sha256]));
  }
  t.db.raw.exec("UPDATE production_jobs SET state = 'cancelled'");
  for (const url of [p.asset_url, p.more_items[0].asset_url]) assert.equal((await file(url)).status, 404);
});

test("the order page and the receipt list every line; no single artwork stands for the order", async () => {
  const t = await paid();
  const v = (await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie })).json;
  const o = v.order ?? v;
  assert.deepEqual(o.items.map((i) => [i.size_label, i.qty, i.unit_minor]), [["30 × 40 cm", 1, UNIT], ["45 × 60 cm", 2, 2468]]);
  assert.equal(o.artwork?.preview_url ?? o.preview_url ?? null, null);
  const r = await W.buildReceipt(t.env, t.orderId);
  assert.deepEqual(r.items.map((i) => [i.quantity, i.amount_minor]), [[1, UNIT], [2, 4936]]);
  assert.equal(r.items.reduce((s, i) => s + i.amount_minor, 0) + r.shipping.amount_minor, r.total.amount_minor);
});

test("cart changed after the quote: 409, no order, no session, the quote stays open and works once the cart is back", async () => {
  const t = await shop();
  const [a, b] = [t.proof(), t.proof(BIG)];
  await t.put(a, 1);
  await t.put(b, 2);
  const q = (await t.quote([{ proof_id: b, quantity: 2 }, { proof_id: a, quantity: 1 }])).json.quote;
  const c = t.proof();
  for (const [change, undo] of [
    [() => t.put(b, 1), () => t.put(b, 2)],
    [() => t.put(c, 1), () => t.call("DELETE", `/v1/cart/items/${c}`, { cookie: t.cookie })],
    [() => t.call("DELETE", `/v1/cart/items/${a}`, { cookie: t.cookie }), () => t.put(a, 1)],
  ]) {
    await change();
    const r = await t.order(q.id);
    assert.deepEqual([r.status, r.json.error], [409, "cart_changed"], r.text);
    await undo();
  }
  assert.deepEqual([t.count("orders"), t.count("order_lines"), pay.count("createCheckoutSession")], [0, 0, 0]);
  assert.equal(t.db.q("SELECT state FROM quotes WHERE id = ?", q.id)[0].state, "open");
  assert.equal((await t.order(q.id)).status, 201);
});

test("a repeat of the same key gets its order although the cart is empty; two keys at once make one order", async () => {
  const t = await shop();
  const a = t.proof();
  await t.put(a, 2);
  const q = (await t.quote([{ proof_id: a, quantity: 2 }])).json.quote;
  const key = "same-key-0123456789abcdef";
  const [x, y] = await Promise.all([t.order(q.id, key), t.order(q.id, "other-key-0123456789abcdef")]);
  assert.deepEqual([t.count("orders"), pay.count("createCheckoutSession")], [1, 1], `${x.text} ${y.text}`);
  const again = await t.order(q.id, key);
  assert.ok([200, 201].includes(again.status), again.text);
  assert.equal(again.json.order.id, t.db.q("SELECT id FROM orders")[0].id);
});

test("no second open order for any of the prints, also when both are placed at once; a paid one needs a confirmation", async () => {
  const t = await shop();
  const [a, b, c] = [t.proof(), t.proof(BIG), t.proof()];
  await t.put(a, 1);
  await t.put(b, 1);
  const both = (await t.quote([{ proof_id: a, quantity: 1 }, { proof_id: b, quantity: 1 }])).json.quote;
  const single = (await quiet(() => t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { proof_id: b, ship_to: ADDRESSES.DE } }))).json.quote;
  // A newer quote replaces the older one; both open is what two tabs can reach.
  t.db.raw.exec("UPDATE quotes SET state = 'open'");
  const [x, y] = await Promise.all([t.order(both.id), t.order(single.id)]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409], `${x.text} ${y.text}`);
  const lost = x.status === 409 ? x : y;
  assert.equal(lost.json.error, "open_order_exists");
  const { id: open } = t.db.q("SELECT id FROM orders")[0];
  assert.equal(lost.json.order_id, open);
  t.db.raw.exec("DELETE FROM cart_items");
  await t.put(b, 1);
  await t.put(c, 1);
  const items = [{ proof_id: c, quantity: 1 }, { proof_id: b, quantity: 1 }];
  let q = (await t.quote(items)).json.quote;
  assert.deepEqual([(await t.order(q.id)).json.error, t.count("orders")], ["open_order_exists", 1]);
  await driveTo(t.db, open, "paid");
  const p = await t.order(q.id);
  assert.deepEqual([p.status, p.json.error, p.json.order_id], [409, "paid_order_exists", open]);
  assert.equal((await t.order(q.id, undefined, { confirm_duplicate: true })).status, 201);
});

test("lines cannot be changed, or deleted while the order is live", async () => {
  const t = await paid();
  for (const col of ["quantity", "unit_amount_minor", "proof_id", "master_sha256"]) {
    assert.throws(() => t.db.raw.prepare(`UPDATE order_lines SET ${col} = ${col}`).run(), /order_lines_immutable/, col);
  }
  assert.throws(() => t.db.raw.prepare("DELETE FROM order_lines").run(), /order_not_terminal/);
  assert.throws(() => t.db.raw.prepare("UPDATE quote_lines SET quantity = 1").run(), /quote_lines_immutable/);
});

test("a payment that is not the sum of the lines and shipping is not printed and is refunded", async () => {
  const t = await ordered();
  pay.complete(t.sid, { amount: t.quote.total.amount_minor - 2468 });
  await t.webhook();
  assert.deepEqual([t.count("production_jobs"), t.count("refunds")], [0, 1]);
  assert.ok(["refund_pending", "refunded", "paid_unfulfillable"].includes(status(t)), status(t));
});

// ── one line fails ─────────────────────────────────────────────────────────
test("the supplier refuses print 2: needs attention; refunding it makes one refund of its price; the rest is printed without it", async () => {
  const t = await paid();
  sup.skus["SYN-GICLEE-45X60-EU"] = { ...sup.skus["SYN-GICLEE-45X60-EU"], exists: false };
  await t.tick();
  assert.equal(status(t), "needs_attention");
  const [r1, r2] = [await t.ops("refund", { line_no: 2 }), await t.ops("refund", { line_no: 2 })];
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r2.status, 200, r2.text);
  const refunds = t.db.q("SELECT * FROM refunds");
  assert.equal(refunds.length, 1);
  assert.deepEqual([refunds[0].amount_minor, refunds[0].order_line_id, refunds[0].idempotency_key], [4936, t.lines(t.orderId)[1].id, `refund:${refunds[0].id}`]);
  assert.equal((await t.ops("refund", { line_no: 9 })).status, 409);
  assert.equal((await t.ops("refund", { line_no: 2, amount_minor: 1 })).status, 400);

  const re = await t.ops("resubmit");
  assert.equal(re.status, 200, re.text);
  await t.tick(t.job.id);
  const sent = sup.calls.filter((c) => c.op === "createOrder").at(-1).input.payload;
  assert.deepEqual([sent.sku, sent.copies, sent.more_items], ["SYN-GICLEE-30X40-EU", 1, undefined]);
  assert.deepEqual(t.db.q("SELECT order_line_id FROM production_job_lines").map((x) => x.order_line_id), [t.lines(t.orderId)[0].id]);
});

test("refunding the last line refunds the rest with the shipping: never more than was paid", async () => {
  const t = await paid();
  await t.ops("refund", { line_no: 1 });
  const last = await t.ops("refund", { line_no: 2 });
  assert.equal(last.status, 200, last.text);
  assert.equal(t.db.q("SELECT SUM(amount_minor) s FROM refunds WHERE state <> 'failed'")[0].s, t.quote.total.amount_minor);
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 0);
  assert.notEqual((await t.ops("refund", { amount_minor: 1 })).status, 200);
});

test("a reprint covers the chosen line, else every line not refunded; a line refunded meanwhile cannot be reprinted", async () => {
  const t = await paid();
  await t.tick();
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "delivered");
  await t.tick(t.job.id, t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h + 99);
  assert.equal(status(t), "delivered");
  assert.equal((await t.ops("reprint", { line_nos: ["2"] })).status, 400);
  assert.equal((await t.ops("reprint", { line_nos: [3] })).status, 409);
  const r = await t.ops("reprint", { line_nos: [2] });
  assert.equal(r.status, 200, r.text);
  const job2 = t.db.q("SELECT id FROM production_jobs WHERE seq = 2")[0].id;
  await t.tick(job2);
  const sent = sup.calls.filter((c) => c.op === "createOrder").at(-1).input.payload;
  assert.deepEqual([sent.sku, sent.copies, sent.more_items], ["SYN-GICLEE-45X60-EU", 2, undefined]);
  assert.equal(t.db.q("SELECT ordered_master_key k FROM order_lines WHERE line_no = 2")[0].k, t.db.q("SELECT master_key k FROM supplier_jobs WHERE job_id = ?", job2)[0].k);

  t.db.raw.exec("UPDATE production_jobs SET state = 'delivered'");
  await t.ops("refund", { line_no: 2 });
  assert.equal((await t.ops("reprint", { line_nos: [2] })).status, 409);
  assert.equal((await t.ops("reprint")).status, 200);
  assert.deepEqual(t.db.q("SELECT l.line_no n FROM production_job_lines p JOIN order_lines l ON l.id = p.order_line_id JOIN production_jobs j ON j.id = p.job_id WHERE j.seq = 3").map((x) => x.n), [1]);
});

test("one missing or wrong file stops the whole parcel before the supplier is called", async () => {
  const t = await paid();
  await t.bucket.put(t.lines(t.orderId)[1].ordered_master_key, new TextEncoder().encode("other bytes"));
  await t.tick();
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 0);
  assert.equal(status(t), "needs_attention");
});

// ── migration ──────────────────────────────────────────────────────────────
test("0051: orders made before it get their line and job line; the down refuses an order of several prints", async () => {
  const down = readFileSync(join(consumerMigrationsDir, "down", "0051_cart_order_lines.down.sql"), "utf8");
  const up = readFileSync(join(consumerMigrationsDir, "0051_cart_order_lines.sql"), "utf8");
  const one = await quiet(() => paidOrder());
  const before = one.db.q("SELECT * FROM order_lines").map((r) => ({ ...r }));
  assert.equal(before.length, 1);
  one.db.raw.exec(down);
  assert.deepEqual(one.db.q("SELECT name FROM sqlite_master WHERE name LIKE '%\\_lines%' ESCAPE '\\' OR name LIKE 'cart%'"), []);
  one.db.raw.exec(up);
  assert.deepEqual(one.db.q("SELECT * FROM order_lines").map((r) => ({ ...r })), before, "the backfill gives the row the Worker writes");
  assert.deepEqual(one.db.q("SELECT job_id, order_line_id FROM production_job_lines").map((r) => ({ ...r })), [{ job_id: one.jobId, order_line_id: before[0].id }]);
  assert.deepEqual(one.db.q("PRAGMA foreign_key_check"), []);

  const many = await paid();
  assert.throws(() => many.db.raw.exec(down), /CHECK/);
  many.db.raw.exec("DROP TABLE IF EXISTS _down_0051");
  assert.equal(many.lines(many.orderId).length, 2);
  await seedOrder(many.db, many.account);
});
