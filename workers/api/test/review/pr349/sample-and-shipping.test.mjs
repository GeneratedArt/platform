// Review of #348 and #349: what one approved sample opens for sale, and which
// shipping rate a size with rates of its own uses.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, makeEnv, seedMember, seedSession } from "../../helpers/env.mjs";
import { caller } from "../../helpers/app.mjs";
import { ADDRESSES, CATALOG, VARIANT_ID, commerceDb, loadCommerceWorker, seedOrderableProof } from "../../fixtures/commerce/builders.mjs";
import { approvalErrors, approveSql } from "../../../scripts/approve_sample.mjs";
import { buildSql, checkCompleteness, validateCatalog } from "../../../scripts/catalog_apply.mjs";

const W = await loadCommerceWorker();
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let sup;
beforeEach(() => W.resetMockSupplier((sup = new W.MockSupplier())));
function shop(catalog = CATALOG, variantId = VARIANT_ID, vars = {}) {
  const db = commerceDb({ catalog });
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", ...vars });
  const account = seedMember(db, "rvsample@example.test");
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const { proofId } = seedOrderableProof(db, account, { variantId });
  return { db, quote: (ship) => quiet(() => call("POST", "/v1/quotes", { cookie, body: { proof_id: proofId, ship_to: ship } })) };
}

test("#348: a sample of the EU supplier product does not open the US supplier product, another SKU and another size, for sale", async () => {
  const s = shop(CATALOG, VARIANT_ID, { REQUIRE_SAMPLE_APPROVAL: "1" });
  // The record of the EU sample passes the approval check of approve_sample.mjs:
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../sample.approval.test.mjs", import.meta.url), "utf8");
  const GOOD = Function("VARIANT_ID", `${/const GOOD = \{[\s\S]*?\n\};/.exec(src)[0]} return GOOD;`)(VARIANT_ID);
  const text = `<!-- sample-record:start -->\n${Object.entries(GOOD).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n<!-- sample-record:end -->\n`;
  assert.equal(GOOD["Supplier SKU"], "SYN-GICLEE-30X40-EU");
  assert.deepEqual(approvalErrors(text, s.db.q("SELECT * FROM variants")[0], s.db.q("SELECT supplier, supplier_sku, size_label FROM variant_regions")), []);
  s.db.raw.exec(approveSql(VARIANT_ID, GOOD["Supplier SKU"], "docs/release/sample-print-2027-01-11.md", 1));
  assert.equal((await s.quote(ADDRESSES.DE)).status, 201);
  const us = await s.quote(ADDRESSES.US);
  console.log("US quote after an EU-only sample:", us.status, us.json.quote?.variant?.size_label, s.db.q("SELECT supplier_sku s FROM quotes WHERE country = 'US'")[0]?.s);
  assert.equal(us.status, 409, "no sample of this supplier product was approved");
});

const BIG = "var_giclee_45x60";
const [ONE] = CATALOG.variants;
const TWO = (active) => ({
  ...CATALOG,
  variants: [ONE, { ...ONE, id: BIG, sku: "GA-PRINT-GICLEE-45X60", name: "45 × 60 cm", master_px_w: 5400, master_px_h: 7200, sheet_w_mm: 450, sheet_h_mm: 600, unit_amount_minor: 2468, sort: 1 }],
  variant_regions: [...CATALOG.variant_regions, ...["EU", "UK", "US"].map((region) => ({ variant_id: BIG, region, supplier: "mock", supplier_sku: `SYN-GICLEE-45X60-${region}`, size_label: "45 × 60 cm", available: 1 }))],
  shipping_rates: [...CATALOG.shipping_rates, ...CATALOG.shippable_countries.filter((c) => c.active === 1).map((c) => ({ id: `rate_big_${c.country.toLowerCase()}`, variant_id: BIG, country: c.country, method: "tracked", amount_minor: 1999, currency: "EUR", tracked: 1, delivery_days_min: 4, delivery_days_max: 8, active }))],
});
test("#349: a size whose own rates are all switched off is refused, not sent at the general rate of the small print", async () => {
  sup.skus["SYN-GICLEE-45X60-EU"] = { ...sup.skus["SYN-GICLEE-30X40-EU"] };
  sup.script.quote = () => { throw new W.SupplierError("unavailable", "timeout"); };
  const s = shop(TWO(1), BIG);
  assert.equal((await s.quote(ADDRESSES.DE)).json.quote.shipping.amount_minor, 1999);
  const off = TWO(0);
  console.log("--check says:", JSON.stringify([...validateCatalog(off), ...checkCompleteness(off)]));
  s.db.raw.exec(buildSql(off).join("\n"));
  const r = await s.quote(ADDRESSES.DE);
  console.log("after the big print's rates are switched off:", r.status, r.json.error ?? r.json.quote.shipping.amount_minor);
  assert.deepEqual([r.status, r.json.error], [409, "no_shipping_rate"]);
});
