// REL-402 (#57): POST /v1/quotes and GET /v1/quotes/:id over the real Worker
// router, the node:sqlite D1 shim, the staging catalogue and the mock supplier.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { apiDir } from "./helpers/d1.mjs";
import { caller, makeCtx } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedProof, quoteRow, insertQuoteRow, ADDRESSES, CATALOG, VARIANT_ID } from "./fixtures/commerce/builders.mjs";

// One bundle exports the Worker and the shared mock, so the test scripts the
// same mock instance the route uses.
const tmp = mkdtempSync(join(tmpdir(), "ga-quotes-"));
const entry = join(tmp, "entry.ts");
const src = (p) => JSON.stringify(join(apiDir, "src", p));
writeFileSync(
  entry,
  `export { default } from ${src("index")};
export { mockSupplier, resetMockSupplier } from ${src("suppliers/index")};
export { MockSupplier } from ${src("suppliers/mock")};
export { SupplierError } from ${src("suppliers/types")};
export { redeemQuote, purgeQuotes } from ${src("db/quotes")};
export { normaliseShipTo, maskPostalCode } from ${src("quotes/address")};
export { priceQuote } from ${src("quotes/price")};
`,
);
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  outfile: join(tmp, "w.mjs"),
  logLevel: "silent",
  plugins: [
    {
      name: "stub-vendor",
      setup(b) {
        b.onResolve({ filter: /(^|\/)(p5|three)\.min\.js$/ }, (a) => ({ path: a.path, namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `export default "";`, loader: "js" }));
        b.onResolve({ filter: /^cloudflare:workers$/ }, (a) => ({ path: a.path, namespace: "stub-cf" }));
        b.onLoad({ filter: /.*/, namespace: "stub-cf" }, () => ({ contents: `export class WorkflowEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }`, loader: "js" }));
      },
    },
  ],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const W = await import(pathToFileURL(join(tmp, "w.mjs")).href);
const worker = W.default;

let mock;
beforeEach(() => {
  mock = new W.MockSupplier();
  W.resetMockSupplier(mock);
});

function setup(over = {}, dbOpts = {}) {
  const db = commerceDb(dbOpts);
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", ...over });
  const account = seedAccount(db);
  const s = seedSession(db, account);
  const call = caller(worker, env);
  return { db, env, account, cookie: s.cookie, call };
}

const post = (t, body, headers = {}) => t.call("POST", "/v1/quotes", { cookie: t.cookie, body, headers });

test("priced quote: amounts from the catalogue, address masked, one supplier call with no personal data", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.equal(r.status, 201, r.text);
  const q = r.json.quote;
  assert.equal(q.state, "open");
  assert.equal(q.currency, "EUR");
  assert.equal(q.item.amount_minor, 1234);
  assert.equal(q.shipping.amount_minor, 111);
  assert.equal(q.total.amount_minor, 1345);
  assert.equal(q.total.tax_included, true);
  assert.equal(q.ship_to.postal_code_masked, "10•••");
  assert.equal(q.terms_version, "0.1.0-draft");
  assert.ok(q.expires_at - q.created_at === 1800);
  assert.equal(r.headers.get("cache-control"), "no-store");
  for (const leak of ["Musterstraße", "Käuferin", "10115", "supplier_sku", "supplier_cost", "SYN-"]) assert.ok(!r.text.includes(leak), leak);
  assert.equal(mock.count("quote"), 1);
  const sent = mock.calls[0].input;
  assert.deepEqual(Object.keys(sent).sort(), ["copies", "currency", "destination", "sku"]);
  assert.deepEqual(Object.keys(sent.destination).sort(), ["country", "postal_code"]);
  const row = t.db.q("SELECT * FROM quotes")[0];
  assert.equal(row.supplier_quote_status, "ok");
  assert.equal(row.shipping_source, "table");
  assert.equal(JSON.parse(row.supplier_cost_json).method, "Standard");
});

test("price, currency, sku or variant in the body is refused as unknown_field", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  for (const extra of [{ price: 1 }, { currency: "USD" }, { sku: "X" }, { variant_id: VARIANT_ID }, { total_minor: 1 }]) {
    const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE, ...extra });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "unknown_field");
  }
  const r = await post(t, { proof_id: proofId, ship_to: { ...ADDRESSES.DE, phone: "1" } });
  assert.equal(r.json.field, "ship_to.phone");
  assert.equal(t.db.q("SELECT count(*) n FROM quotes")[0].n, 0);
});

test("proof gates: missing, other account, unapproved, sample, not kept", async () => {
  const t = setup();
  const other = seedAccount(t.db);
  const theirs = seedProof(t.db, other);
  const cases = [
    ["pf_missing", 404, "proof_not_found"],
    [theirs.proofId, 404, "proof_not_found"],
    [seedProof(t.db, t.account, { approved: false }).proofId, 409, "proof_not_approved"],
    [seedProof(t.db, t.account, { sample: true }).proofId, 409, "sample_not_printable"],
    [seedProof(t.db, t.account, { status: "saving" }).proofId, 404, "proof_not_found"],
  ];
  for (const [pid, status, error] of cases) {
    const r = await post(t, { proof_id: pid, ship_to: ADDRESSES.DE });
    assert.equal(r.status, status, pid);
    assert.equal(r.json.error, error);
  }
  assert.equal(mock.count("quote"), 0);
});

test("address validation: control characters, postal pattern, required region, unsupported country", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const bad = async (ship) => (await post(t, { proof_id: proofId, ship_to: ship })).json;
  assert.deepEqual((await bad({ ...ADDRESSES.DE, name: "a\u0000b" })).fields, [{ field: "name", code: "invalid_characters" }]);
  assert.deepEqual((await bad({ ...ADDRESSES.DE, line1: "x‮y" })).fields, [{ field: "line1", code: "invalid_characters" }]);
  assert.deepEqual((await bad({ ...ADDRESSES.DE, postal_code: "1011" })).fields, [{ field: "postal_code", code: "invalid_format" }]);
  assert.deepEqual((await bad({ ...ADDRESSES.US, region: "" })).fields, [{ field: "region", code: "required" }]);
  assert.deepEqual((await bad({ ...ADDRESSES.DE, name: "x".repeat(71) })).fields, [{ field: "name", code: "too_long" }]);
  const jp = await post(t, { proof_id: proofId, ship_to: { ...ADDRESSES.DE, country: "JP", postal_code: "100-0001" } });
  assert.equal(jp.status, 422);
  assert.equal(jp.json.error, "unshippable_country");
  // Lower-case country and a lower-case UK postcode are normalised, not refused.
  const gb = await post(t, { proof_id: proofId, ship_to: { ...ADDRESSES.GB, country: "gb", postal_code: "sw1a 1aa" } });
  assert.equal(gb.status, 201, gb.text);
  assert.equal(gb.json.quote.ship_to.country, "GB");
});

test("one open quote per proof: a new quote supersedes the previous one", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const a = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  const b = await post(t, { proof_id: proofId, ship_to: ADDRESSES.CH });
  assert.equal(b.status, 201);
  assert.equal(b.json.quote.shipping.amount_minor, 333);
  const states = Object.fromEntries(t.db.q("SELECT id, state FROM quotes").map((r) => [r.id, r.state]));
  assert.equal(states[a.json.quote.id], "superseded");
  assert.equal(states[b.json.quote.id], "open");
  const ra = await t.call("GET", `/v1/quotes/${a.json.quote.id}`, { cookie: t.cookie, origin: null });
  assert.equal(ra.json.quote.state, "superseded");
});

test("Idempotency-Key: replay returns the same quote; a different body conflicts", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const h = { "Idempotency-Key": "k-0123456789" };
  const a = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE }, h);
  const b = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE }, h);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.json.replayed, true);
  assert.equal(b.json.quote.id, a.json.quote.id);
  assert.equal(mock.count("quote"), 1);
  const c = await post(t, { proof_id: proofId, ship_to: ADDRESSES.CH }, h);
  assert.equal(c.status, 409);
  assert.equal(c.json.error, "idempotency_conflict");
  // Keys are scoped per account.
  const other = seedAccount(t.db);
  const s2 = seedSession(t.db, other);
  const p2 = seedProof(t.db, other);
  const d = await t.call("POST", "/v1/quotes", { cookie: s2.cookie, body: { proof_id: p2.proofId, ship_to: ADDRESSES.DE }, headers: h });
  assert.equal(d.status, 201);
});

test("supplier outages: table rate proceeds as unavailable; refusals fail the quote", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  for (const code of ["timeout", "unavailable", "rate_limited", "auth", "bad_response"]) {
    mock.script.quote = () => { throw new W.SupplierError(code); };
    const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
    assert.equal(r.status, 201, code);
  }
  assert.equal(t.db.q("SELECT supplier_quote_status s FROM quotes WHERE state='open'")[0].s, "unavailable");
  mock.script.quote = () => { throw new W.SupplierError("not_found"); };
  let r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.deepEqual([r.status, r.json.error], [409, "variant_unavailable"]);
  mock.script.quote = () => [];
  r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.deepEqual([r.status, r.json.error], [422, "unshippable_country"]);
});

test("supplier unconfigured still prices from the table; with no table rate it is no_shipping_rate", async () => {
  const t = setup({ SUPPLIER: undefined });
  const { proofId } = seedProof(t.db, t.account);
  assert.equal((await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE })).status, 201);
  t.db.raw.exec("DELETE FROM shipping_rates WHERE country = 'DE'");
  const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.deepEqual([r.status, r.json.error], [409, "no_shipping_rate"]);
});

test("no table rate: cheapest tracked supplier method in the catalogue currency", async () => {
  const t = setup();
  t.db.raw.exec("DELETE FROM shipping_rates WHERE country = 'DE'");
  const { proofId } = seedProof(t.db, t.account);
  const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.quote.shipping.amount_minor, 300);
  assert.equal(r.json.quote.shipping.method, "Standard");
  assert.equal(r.json.quote.total.amount_minor, 1534);
});

test("an unavailable region refuses before the supplier is asked", async () => {
  const t = setup();
  t.db.raw.exec("UPDATE variant_regions SET available = 0 WHERE region = 'EU'");
  const { proofId } = seedProof(t.db, t.account);
  const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.deepEqual([r.status, r.json.error], [409, "variant_unavailable"]);
  assert.equal(mock.count("quote"), 0);
});

test("checkout closed: flag off, terms unset, proofs tables absent, mock refused in production", async () => {
  for (const [over, dbOpts, reason] of [
    [{ CHECKOUT_ENABLED: undefined }, {}, undefined],
    [{ CHECKOUT_ENABLED: "true" }, {}, undefined],
    [{ TERMS_VERSION: " " }, {}, "terms_unpublished"],
    [{}, { withProofs: false }, "proofs_unavailable"],
  ]) {
    const t = setup(over, dbOpts);
    const r = await post(t, { proof_id: "pf_x", ship_to: ADDRESSES.DE });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, "checkout_closed");
    assert.equal(r.json.reason, reason);
  }
  // Production with SUPPLIER=mock: getSupplierClient refuses, the table rate
  // still prices, and the quote records the supplier as unavailable.
  const t = setup({ ENVIRONMENT: "production" });
  const { proofId } = seedProof(t.db, t.account);
  const r = await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE });
  assert.equal(r.status, 201);
  assert.equal(mock.count(), 0);
});

test("guards: no session 401, foreign origin 403, rate limit 429", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  assert.equal((await t.call("POST", "/v1/quotes", { body: { proof_id: proofId, ship_to: ADDRESSES.DE } })).status, 401);
  assert.equal((await t.call("POST", "/v1/quotes", { cookie: t.cookie, origin: "https://evil.example", body: {} })).status, 403);
  // 22 calls: even if a minute boundary resets the window once, one of
  // the two windows sees more than 10.
  const statuses = [];
  for (let i = 0; i < 22; i++) statuses.push((await post(t, { proof_id: proofId, ship_to: ADDRESSES.DE })).status);
  assert.ok(statuses.includes(429), statuses.join());
});

test("GET /v1/quotes/:id: owner only, expired derived, no-store", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const open = insertQuoteRow(t.db, quoteRow(t.account, proofId));
  const expired = insertQuoteRow(t.db, quoteRow(t.account, "pf_old", { expired: true }));
  const r = await t.call("GET", `/v1/quotes/${open.id}`, { cookie: t.cookie, origin: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.quote.state, "open");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal((await t.call("GET", `/v1/quotes/${expired.id}`, { cookie: t.cookie, origin: null })).json.quote.state, "expired");
  const other = seedSession(t.db, seedAccount(t.db));
  const x = await t.call("GET", `/v1/quotes/${open.id}`, { cookie: other.cookie, origin: null });
  assert.deepEqual([x.status, x.json.error], [404, "quote_not_found"]);
  assert.equal((await t.call("GET", "/v1/quotes/not-an-id", { cookie: t.cookie, origin: null })).status, 404);
});

test("redeemQuote is single-use and refuses an expired or foreign quote", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  const q = insertQuoteRow(t.db, quoteRow(t.account, proofId));
  const now = Math.floor(Date.now() / 1000);
  const results = await Promise.all([1, 2, 3].map((i) => W.redeemQuote(t.db, { quoteId: q.id, accountId: t.account, orderId: `ord_${i}`, now })));
  assert.equal(results.filter(Boolean).length, 1);
  const exp = insertQuoteRow(t.db, quoteRow(t.account, "pf_e", { expired: true }));
  assert.equal(await W.redeemQuote(t.db, { quoteId: exp.id, accountId: t.account, orderId: "o", now }), false);
  const mine = insertQuoteRow(t.db, quoteRow(t.account, "pf_f"));
  assert.equal(await W.redeemQuote(t.db, { quoteId: mine.id, accountId: "acct_other", orderId: "o", now }), false);
  // The schema refuses a redeemed row without an order id.
  assert.throws(() => t.db.raw.exec(`UPDATE quotes SET state = 'redeemed' WHERE id = '${mine.id}'`), /CHECK/);
});

test("purge: expires lapsed quotes and drops unredeemed addresses after 7 days", async () => {
  const t = setup();
  const now = Math.floor(Date.now() / 1000);
  const lapsed = insertQuoteRow(t.db, quoteRow(t.account, "pf_1", { expired: true }));
  const old = insertQuoteRow(t.db, quoteRow(t.account, "pf_2", { state: "superseded", created_at: now - 8 * 86400, expires_at: now - 8 * 86400 + 1800 }));
  const redeemed = insertQuoteRow(t.db, quoteRow(t.account, "pf_3", { state: "redeemed", created_at: now - 8 * 86400, redeemed_at: now, redeemed_order_id: "ord_1" }));
  const res = await W.purgeQuotes(t.db, now);
  assert.deepEqual(res, { expired: 1, scrubbed: 1 });
  const get = (id) => t.db.q("SELECT state, ship_to_json FROM quotes WHERE id = ?", id)[0];
  assert.equal(get(lapsed.id).state, "expired");
  assert.equal(get(old.id).ship_to_json, null);
  assert.ok(get(redeemed.id).ship_to_json);
});

test("no address reaches a log line on a supplier error", async () => {
  const t = setup();
  const { proofId } = seedProof(t.db, t.account);
  mock.script.quote = () => { throw new W.SupplierError("timeout"); };
  const logs = await captureLogs(() => post(t, { proof_id: proofId, ship_to: ADDRESSES.DE }));
  const all = JSON.stringify(logs);
  assert.ok(all.includes("quote_supplier_error"));
  for (const s of ["Musterstraße", "10115", "Käuferin", "Berlin"]) assert.ok(!all.includes(s), s);
});

test("pure pricing: catalogue currency only, inclusive tax, total = item + shipping", () => {
  const data = {
    products: [], variants: [{ id: "v", currency: "EUR", unit_amount_minor: 1000 }],
    regions: [{ variant_id: "v", region: "EU", supplier: "mock", supplier_sku: "S", size_label: "x", available: 1 }],
    countries: [{ country: "DE", region: "EU", postal_code_pattern: null, region_required: 0 }],
    rates: [],
  };
  const q = (currency, shipping_minor, method) => ({ method, tracked: true, items_minor: 1, shipping_minor, tax_minor: null, currency, delivery_days_min: 1, delivery_days_max: 2 });
  const r = W.priceQuote(data, "v", "DE", { status: "ok", quotes: [q("USD", 1, "Cheap-USD"), q("EUR", 50, "B"), q("EUR", 40, "A")] });
  assert.equal(r.quote.shipping_method, "A");
  assert.equal(r.quote.total_minor, 1040);
  assert.equal(W.priceQuote(data, "v", "DE", { status: "ok", quotes: [q("USD", 1, "x")] }).error, "no_shipping_rate");
  assert.equal(W.priceQuote(data, "missing", "DE", { status: "unavailable" }).error, "variant_unavailable");
  assert.equal(W.maskPostalCode("SW1A 1AA"), "SW••••");
  assert.equal(W.maskPostalCode("1"), "••");
});
