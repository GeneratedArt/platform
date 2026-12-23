// REL-412 (#90): a second print size is catalogue data, not code. A synthetic
// 45 × 60 cm size with its own supplier product, regional price, shipping and
// sample approval goes from the catalogue to the supplier. Every amount,
// SKU and size here is made up.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { captureLogs, makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { caller } from "./helpers/app.mjs";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { ledgerDb, applyPending } from "./helpers/migrationLedger.mjs";
import { CATALOG, commerceDb, seedOrderableProof, loadCommerceWorker, paidOrder, catalogSqlBefore, ADDRESSES, VARIANT_ID } from "./fixtures/commerce/builders.mjs";
import { buildSql, checkCompleteness, validateCatalog } from "../scripts/catalog_apply.mjs";
import { approveSql } from "../scripts/approve_sample.mjs";

const W = await loadCommerceWorker();
const BIG = "var_giclee_45x60";
const [ONE] = CATALOG.variants;
const TWO = {
  ...CATALOG,
  variants: [ONE, { ...ONE, id: BIG, sku: "GA-PRINT-GICLEE-45X60", name: "45 × 60 cm, unframed", master_px_w: 5400, master_px_h: 7200, sheet_w_mm: 450, sheet_h_mm: 600, unit_amount_minor: 2468, sort: 1 }],
  variant_regions: [
    ...CATALOG.variant_regions,
    { variant_id: BIG, region: "EU", supplier: "mock", supplier_sku: "SYN-GICLEE-45X60-EU", size_label: "45 × 60 cm", available: 1 },
    { variant_id: BIG, region: "UK", supplier: "mock", supplier_sku: "SYN-GICLEE-45X60-UK", size_label: "45 × 60 cm", unit_amount_minor: 2700, available: 1 },
    { variant_id: BIG, region: "US", supplier: "mock", supplier_sku: "SYN-GICLEE-18X24-US", size_label: "18 × 24 in", available: 0 },
  ],
  shipping_rates: [
    ...CATALOG.shipping_rates,
    { id: "rate_big_de", variant_id: BIG, country: "DE", method: "tracked", amount_minor: 555, currency: "EUR", tracked: 1, delivery_days_min: 4, delivery_days_max: 8, active: 1 },
    { id: "rate_big_gb", variant_id: BIG, country: "GB", method: "tracked", amount_minor: 777, currency: "EUR", tracked: 1, delivery_days_min: 5, delivery_days_max: 9, active: 1 },
  ],
};
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  for (const r of TWO.variant_regions) sup.skus[r.supplier_sku] ??= { ...sup.skus["SYN-GICLEE-30X40-EU"], countries: ["DE", "FR", "GB"] };
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

let n = 0;
async function shop(vars = {}) {
  const db = commerceDb({ catalog: TWO });
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", ...vars });
  const account = seedMember(db, `size${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = (variantId) => seedOrderableProof(db, account, { variantId }).proofId;
  return {
    db, env, call, cookie, proof,
    sizes: async (q = "") => Object.fromEntries((await call("GET", `/v1/catalog${q}`)).json.products[0].variants.map((v) => [v.id, v])),
    quote: (proofId, ship) => quiet(() => call("POST", "/v1/quotes", { cookie, body: { proof_id: proofId, ship_to: ship } })),
  };
}

test("catalogue: two sizes; the region's price with a country, a note that it varies without one", async () => {
  const s = await shop();
  const all = await s.sizes();
  assert.deepEqual(all[BIG].price, { amount_minor: 2468, currency: "EUR", tax_included: true, varies_by_country: true });
  assert.equal(all[VARIANT_ID].price.varies_by_country, undefined);
  assert.deepEqual(all[BIG].sheet_mm, { w: 450, h: 600 });
  const gb = await s.sizes("?country=GB");
  assert.deepEqual([gb[BIG].price.amount_minor, gb[BIG].price.varies_by_country, gb[VARIANT_ID].price.amount_minor], [2700, undefined, ONE.unit_amount_minor]);
  assert.deepEqual([(await s.sizes("?country=US"))[BIG].available, (await s.sizes("?country=US"))[VARIANT_ID].available], [false, true]);
});

test("quotes: each proof is priced as its own size, with that size's shipping; no rate of its own means no quote", async () => {
  const s = await shop();
  const big = s.proof(BIG), one = s.proof(VARIANT_ID);
  const amounts = async (p, ship) => { const r = await s.quote(p, ship); assert.equal(r.status, 201, r.text); const q = s.db.q("SELECT * FROM quotes WHERE id = ?", r.json.quote.id)[0]; return [q.item_minor, q.shipping_minor, q.total_minor, q.supplier_sku]; };
  assert.deepEqual(await amounts(big, ADDRESSES.DE), [2468, 555, 3023, "SYN-GICLEE-45X60-EU"]);
  assert.deepEqual(await amounts(big, ADDRESSES.GB), [2700, 777, 3477, "SYN-GICLEE-45X60-UK"]);
  assert.deepEqual(await amounts(one, ADDRESSES.DE), [ONE.unit_amount_minor, 111, ONE.unit_amount_minor + 111, "SYN-GICLEE-30X40-EU"]);
  sup.script.quote = () => { throw new W.SupplierError("unavailable", "timeout"); };
  const ch = await s.quote(big, ADDRESSES.CH);
  assert.deepEqual([ch.status, ch.json.error], [409, "no_shipping_rate"], "the general rate is not used for a size with its own");
  assert.equal((await s.quote(one, ADDRESSES.CH)).status, 201);
});

test("off sale: an unapproved, switched-off or unknown supplier product refuses the second size and leaves the first alone", async () => {
  const s = await shop({ REQUIRE_SAMPLE_APPROVAL: "1" });
  s.db.raw.exec(approveSql(VARIANT_ID, "r", 1));
  const big = s.proof(BIG), one = s.proof(VARIANT_ID);
  const both = async () => [await s.quote(big, ADDRESSES.DE), await s.quote(one, ADDRESSES.DE)].map((r) => r.json.error ?? r.status);
  assert.deepEqual(await both(), ["variant_unavailable", 201]);
  assert.equal((await s.sizes())[BIG].available, false);
  s.db.raw.exec(approveSql(BIG, "r", 1));
  assert.deepEqual(await both(), [201, 201]);
  s.db.raw.prepare("INSERT INTO supplier_sku_checks (supplier, api_version, sku, region, sku_exists, available, detail_code, checked_at) VALUES ('mock', 'v', 'SYN-GICLEE-45X60-EU', 'EU', 0, 0, 'not_found', 1)").run();
  assert.deepEqual(await both(), ["variant_unavailable", 201]);
  s.db.raw.exec(`DELETE FROM supplier_sku_checks; UPDATE variants SET active = 0 WHERE id = '${BIG}'`);
  assert.deepEqual(await both(), ["variant_unavailable", 201]);
});

test("a paid order for the second size reaches the supplier as that size, also after the size is taken off sale", async () => {
  const t = await quiet(() => paidOrder({ catalog: TWO, variantId: BIG }));
  assert.deepEqual([t.snap.size_label, t.snap.item_minor, t.snap.shipping_minor, t.snap.total_minor], ["45 × 60 cm", 2468, 555, 3023]);
  t.db.raw.exec(`UPDATE variants SET active = 0, unit_amount_minor = 1 WHERE id = '${BIG}'`);
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1));
  assert.equal(t.db.q("SELECT status s FROM orders")[0].s, "in_production");
  assert.match(JSON.stringify([...sup.orders.values()]), /SYN-GICLEE-45X60-EU/);
  const o = (await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie })).json.order;
  assert.deepEqual([o.items[0].size_label, o.items[0].unit_minor, o.total_minor], ["45 × 60 cm", 2468, 3023]);
});

test("0050: general rates kept under every size, one rate per size, country and method; down keeps only the general ones", () => {
  const db = ledgerDb({ upTo: "0049_zzz" });
  const drop = (rows, k) => rows.map(({ [k]: _, ...r }) => r);
  db.raw.exec(catalogSqlBefore(50, 1));
  const ddl = () => db.q("SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('shipping_rates', 'variant_regions') AND sql IS NOT NULL ORDER BY name").map((r) => r.sql.replace(/\s+/g, " ").replaceAll('"', ""));
  const rates = db.q("SELECT * FROM shipping_rates ORDER BY id"), regions = db.q("SELECT * FROM variant_regions"), before = ddl();
  assert.equal(rates.length, CATALOG.shipping_rates.length);
  assert.deepEqual(applyPending(db, { upTo: "0050_zzz" }), ["0050_variant_region_pricing.sql"]);
  assert.deepEqual(drop(db.q("SELECT * FROM shipping_rates ORDER BY id"), "variant_id"), rates);
  const add = (id, v) => db.raw.prepare("INSERT INTO shipping_rates (id, variant_id, country, method, amount_minor, currency, tracked, active) VALUES (?, ?, 'DE', 'tracked', 1, 'EUR', 1, 1)").run(id, v);
  assert.throws(() => add("dup", null), /UNIQUE/);
  add("own", VARIANT_ID);
  assert.throws(() => add("own2", VARIANT_ID), /UNIQUE/);
  assert.throws(() => add("none", "var_none"), /FOREIGN/);
  assert.throws(() => db.raw.exec("UPDATE variant_regions SET unit_amount_minor = 0"), /CHECK/);
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", "0050_variant_region_pricing.down.sql"), "utf8"));
  assert.deepEqual(db.q("SELECT * FROM shipping_rates ORDER BY id"), rates);
  assert.deepEqual(db.q("SELECT * FROM variant_regions"), regions);
  assert.deepEqual(ddl(), before);
});

test("a size whose own rates are all switched off is refused, never sent at the general rate", async () => {
  const s = await shop();
  const id = s.proof(BIG);
  sup.script.quote = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await s.quote(id, ADDRESSES.DE)).json.quote.shipping.amount_minor, 555);
  const off = { ...TWO, shipping_rates: TWO.shipping_rates.map((r) => (r.variant_id === BIG ? { ...r, active: 0 } : r)) };
  s.db.raw.exec(buildSql(off).join("\n"));
  const r = await s.quote(id, ADDRESSES.DE);
  assert.deepEqual([r.status, r.json.error], [409, "no_shipping_rate"]);
  assert.match(checkCompleteness(off).join("\n"), /country DE .* for var_giclee_45x60, which has rates of its own/);
});

test("a region added after the sample was approved takes the approval back only for a new supplier product", async () => {
  const s = await shop();
  const approved = () => s.db.q("SELECT sample_approved_at a FROM variants WHERE id = ?", BIG)[0].a;
  const add = (region, sku) => s.db.raw.prepare("INSERT INTO variant_regions (variant_id, region, supplier, supplier_sku, size_label, available) VALUES (?, ?, 'mock', ?, 'x', 1)").run(BIG, region, sku);
  s.db.raw.exec("DELETE FROM variant_regions WHERE region = 'US'");
  s.db.raw.prepare("UPDATE variants SET sample_approved_at = 1 WHERE id = ?").run(BIG);
  add("US", "SYN-GICLEE-45X60-EU");
  assert.equal(approved(), 1);
  s.db.raw.exec(buildSql(TWO).join("\n"));
  assert.equal(approved(), null, "the US region got another product");
  s.db.raw.prepare("UPDATE variants SET sample_approved_at = 1 WHERE id = ?").run(BIG);
  s.db.raw.exec(buildSql(TWO).join("\n"));
  assert.equal(approved(), 1, "applying the same file again changes nothing");
  s.db.raw.exec("DELETE FROM variant_regions WHERE region = 'US'");
  s.db.raw.exec(buildSql(TWO).join("\n"));
  assert.equal(approved(), null, "a new region with a new product");
});

test("catalogue file: a size with its own rates needs one for every country it is sold in", () => {
  assert.deepEqual(validateCatalog(TWO), []);
  const e = checkCompleteness(TWO).join("\n");
  assert.match(e, /country FR .* for var_giclee_45x60, which has rates of its own/);
  assert.doesNotMatch(e, /country DE .*shipping rate/);
  const bad = structuredClone(TWO);
  bad.shipping_rates.at(-1).variant_id = "var_none";
  bad.variant_regions.at(-2).unit_amount_minor = 0;
  assert.equal(validateCatalog(bad).length, 2);
});
