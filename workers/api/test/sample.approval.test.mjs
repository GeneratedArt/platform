// REL-411 (#83): the physical sample gate, its record and the approval.
// Synthetic record and catalogue; no print was made and nothing is ordered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { seedMember, seedSession, makeEnv } from "./helpers/env.mjs";
import { caller } from "./helpers/app.mjs";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { ledgerDb, applyPending } from "./helpers/migrationLedger.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, paidOrder, ADDRESSES, VARIANT_ID } from "./fixtures/commerce/builders.mjs";
import { FIELDS, checkSampleRecord, checkSampleFiles } from "../scripts/check_sample_record.mjs";
import { approvalErrors, approveSql, inchSheet, revokeSql, statusSql, RECORD_RE } from "../scripts/approve_sample.mjs";
import { checkProductionVars } from "../scripts/check_prod_config.mjs";

const W = await loadCommerceWorker();
const EU = "SYN-GICLEE-30X40-EU", UK = "SYN-GICLEE-30X40-UK", US = "SYN-GICLEE-12X16-US";
const root = new URL("../../../", import.meta.url);
const GOOD = {
  "Variant id": VARIANT_ID, Supplier: "Synthetic supplier", "API version": "v0", "Supplier SKU": "SYN-GICLEE-30X40-EU", Paper: "Cotton rag, matte",
  "Tolerance written on": "2027-01-02", "Trim tolerance (mm)": "1", "Scale tolerance (mm per 100 mm)": "0.5", "Sandbox quote attached": "yes",
  "Order date": "2027-01-03", "Order method": "dashboard", "Shipping method": "tracked", "Days to delivery": "6", "Packaging and damage": "tube, no damage",
  "Master size (px)": "3600 x 4800", "Artwork file sha256": "a".repeat(64), "Calibration file sha256": "b".repeat(64), "Ordered sheet (mm)": "300 x 400",
  "Measured on": "2027-01-10", "Sheet width (mm)": "300.5", "Sheet height (mm)": "399.5", "Edge to 3 mm line (mm)": "2.8 / 3.1 / 3 / 2.9", "Edge to 5 mm line (mm)": "4.8 / 5.1 / 5 / 4.9",
  "Trim line visible": "yes / no / no / yes", "Horizontal 100 mm bar (mm)": "100.1", "Vertical 100 mm bar (mm)": "99.9", "Grey ramp cast": "no", "Grey ramp first and last step seen": "2 / 20",
  "Patch comparison": "accepted", "Line pair sharpness": "2 px clear", "Smallest readable text (pt)": "6", "Packing slip and label show": "name, address, reference", "Photos with a ruler, no address in frame": "yes",
  Outcome: "approved", Corrections: "none", "Second sample or waiver": "none", "Owner name": "Synthetic Owner", "Owner decision date": "2027-01-11",
};
const record = (over = {}) => `<!-- sample-record:start -->\n${Object.entries({ ...GOOD, ...over }).filter(([, v]) => v !== undefined).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n<!-- sample-record:end -->\n`;
const errs = (over) => checkSampleRecord(record(over)).errors;

async function buyer(vars = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", REQUIRE_SAMPLE_APPROVAL: "1", ...vars });
  const account = seedMember(db, "sample@example.test");
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account);
  return {
    db,
    available: async (q = "") => (await call("GET", `/v1/catalog${q}`)).json.products[0].variants.map((v) => [v.available, v.unavailable_reason]),
    quote: (to = "DE") => call("POST", "/v1/quotes", { cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES[to] } }),
  };
}

test("REQUIRE_SAMPLE_APPROVAL=1: not for sale before approval, for sale after, not after revoke; unset sells as before", async () => {
  const b = await buyer();
  const closed = [[false, "region_unavailable"]];
  assert.deepEqual(await b.available(), closed);
  assert.deepEqual(await b.available("?country=DE"), closed);
  const q = await b.quote();
  assert.deepEqual([q.status, q.json.error], [409, "variant_unavailable"]);
  b.db.raw.exec(approveSql(VARIANT_ID, EU, "docs/release/sample-print-2027-01-11.md", 1_800_000_000));
  assert.equal(b.db.q("SELECT record r FROM sample_approvals")[0].r, "docs/release/sample-print-2027-01-11.md");
  assert.deepEqual(await b.available("?country=DE"), [[true, undefined]]);
  assert.equal((await b.quote()).status, 201);
  b.db.raw.exec(revokeSql(VARIANT_ID));
  assert.deepEqual(await b.available(), closed);
  const off = await buyer({ REQUIRE_SAMPLE_APPROVAL: undefined });
  assert.deepEqual(await off.available(), [[true, undefined]]);
  assert.equal((await off.quote()).status, 201);
});

test("a paid order is still made after its approval is taken back", async () => {
  const t = await paidOrder();
  t.env.REQUIRE_SAMPLE_APPROVAL = "1";
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  W.resetMockSupplier(new W.MockSupplier());
  await W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1);
  assert.equal(t.db.q("SELECT status s FROM orders")[0].s, "in_production");
});

test("each supplier product needs its own sample; regions with the same product share it", async () => {
  const b = await buyer();
  const quotes = async () => [await b.quote("DE"), await b.quote("GB"), await b.quote("US")].map((r) => r.json.error ?? r.status);
  const no = "variant_unavailable";
  b.db.raw.exec(approveSql(VARIANT_ID, EU, "r", 1));
  assert.deepEqual(await quotes(), [201, no, no]);
  assert.deepEqual(await b.available("?country=US"), [[false, "region_unavailable"]]);
  assert.deepEqual(b.db.q(statusSql(VARIANT_ID)).map((r) => [r.region, r.approved_at]), [["EU", 1], ["UK", null], ["US", null]]);
  b.db.raw.exec(approveSql(VARIANT_ID, US, "r2", 2));
  assert.deepEqual(await quotes(), [201, no, 201]);
  b.db.raw.exec(`UPDATE variant_regions SET supplier_sku = '${EU}' WHERE region = 'UK'`);
  assert.deepEqual(await b.available("?country=GB"), [[true, undefined]]);
  b.db.raw.exec(revokeSql(VARIANT_ID, US));
  assert.deepEqual([await b.available("?country=GB"), await b.available("?country=US")], [[[true, undefined]], [[false, "region_unavailable"]]]);
  b.db.raw.exec(approveSql(VARIANT_ID, "SYN-OTHER", "r", 3));
  assert.equal(b.db.q("SELECT COUNT(*) n FROM sample_approvals")[0].n, 2, "a product that is not sold cannot be approved");
});

test("another paper or size takes every approval away, another supplier product that region's; a price or name does not", async () => {
  const b = await buyer();
  const approve = () => { for (const sku of [EU, UK]) b.db.raw.exec(approveSql(VARIANT_ID, sku, "r", 1)); };
  const open = async () => [(await b.available("?country=DE"))[0][0], (await b.available("?country=GB"))[0][0]];
  approve();
  b.db.raw.exec("UPDATE variants SET unit_amount_minor = 999, name = 'x', paper = paper, sheet_w_mm = sheet_w_mm; UPDATE variant_regions SET size_label = 'x', supplier_sku = supplier_sku");
  assert.deepEqual(await open(), [true, true]);
  for (const sql of ["UPDATE variants SET paper = 'Other'", "UPDATE variants SET master_px_w = 3601", "UPDATE variants SET sheet_h_mm = 401"]) {
    approve();
    b.db.raw.exec(sql);
    assert.deepEqual(await open(), [false, false], sql);
  }
  approve();
  b.db.raw.exec("UPDATE variant_regions SET supplier_sku = 'OTHER' WHERE region = 'UK'");
  assert.deepEqual(await open(), [true, false]);
});

test("0053: an approval from before names no product and opens nothing; down restores the schema", () => {
  const db = ledgerDb({ upTo: "0052_zzz" });
  const ddl = () => db.q("SELECT name, sql FROM sqlite_master ORDER BY name");
  const before = ddl();
  assert.deepEqual(applyPending(db, { upTo: "0053_zzz" }), ["0053_sample_approval_per_product.sql"]);
  assert.equal(db.q("SELECT COUNT(*) n FROM sample_approvals")[0].n, 0);
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", "0053_sample_approval_per_product.down.sql"), "utf8"));
  assert.deepEqual(ddl(), before);
});

test("0049: rows kept, nothing approved; down restores the schema", () => {
  const db = ledgerDb({ upTo: "0048_zzz" });
  const ddl = () => db.q("SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('variants', 'variant_regions') ORDER BY name");
  const before = ddl();
  assert.deepEqual(applyPending(db, { upTo: "0049_zzz" }), ["0049_variant_sample_approval.sql"]);
  assert.equal(ddl().length, before.length + 2);
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", "0049_variant_sample_approval.down.sql"), "utf8"));
  assert.deepEqual(ddl(), before);
});

test("record: every field is required and checked; measurements are held to the tolerance written before", () => {
  assert.deepEqual(errs(), []);
  for (const k of Object.keys(FIELDS)) {
    assert.match(errs({ [k]: undefined }).join(), /missing/, k);
    assert.match(errs({ [k]: "<fill>" }).join(), /not filled/, k);
  }
  assert.match(errs({ "Tolerance written on": "2027-01-11" }).join(), /written after measuring/);
  assert.match(errs({ "Sheet width (mm)": "298" }).join(), /Sheet width/);
  assert.match(errs({ "Edge to 5 mm line (mm)": "4.8 / 0 / 5 / 4.9" }).join(), /not on the sheet \(right\)/);
  assert.match(errs({ "Vertical 100 mm bar (mm)": "101" }).join(), /scale tolerance/);
  assert.match(errs({ "Grey ramp cast": "yes" }).join(), /colour cast/);
  assert.deepEqual(errs({ Outcome: "rejected", "Sheet width (mm)": "290", "Grey ramp cast": "yes" }), []);
  assert.equal(errs({ Outcome: "approved with corrections" }).length, 2);
  assert.deepEqual(errs({ Outcome: "approved with corrections", Corrections: "#53", "Second sample or waiver": "waiver 2027-01-11" }), []);
  assert.match(errs({ "Owner name": "owner@example.test" }).join(), /email/);
  assert.match(errs({ Supplier: "0f8fad5b-d9cb-469f-a165-70867728950e" }).join(), /a key/);
  const template = readFileSync(new URL("docs/release/sample-print-template.md", root), "utf8");
  const t = checkSampleRecord(template);
  assert.deepEqual(Object.keys(t.values), Object.keys(FIELDS));
  assert.ok(t.errors.every((e) => /not filled/.test(e)), t.errors.join());
});

test("approval: only for the variant that was measured, never for a rejected sample", () => {
  const db = commerceDb();
  const row = db.q("SELECT * FROM variants")[0];
  const skus = db.q("SELECT supplier, supplier_sku, size_label FROM variant_regions");
  const why = (over, r = row) => approvalErrors(record(over), r, skus).join();
  assert.equal(why(), "");
  assert.match(why({ Outcome: "rejected" }), /rejected/);
  assert.match(why({ "Variant id": "var_other" }), /is about var_other/);
  assert.match(why({ Paper: "Other paper" }), /paper/);
  assert.match(why({ "Master size (px)": "5906 x 8268" }), /master size/);
  assert.match(why({ "Supplier SKU": "SYN-OTHER" }), /supplier SKU/);
  // The US product is another sheet: its record names the size it is sold as.
  const inches = { "Supplier SKU": US, "Ordered sheet (mm)": "305 x 406", "Sheet width (mm)": "304.8", "Sheet height (mm)": "406.4" };
  assert.equal(why(inches), "");
  assert.match(why({ ...inches, "Supplier SKU": EU }), /sheet size/);
  assert.match(why({ "Supplier SKU": US }), /sold as \(305 x 406\)/);
  assert.deepEqual(["30 × 40 cm", "12 × 16 in", "A3", null].map(inchSheet), [null, "305 x 406", null, null]);
  assert.match(approvalErrors(record(), row, [...skus, { ...skus[0], supplier_sku: EU, supplier: "other" }]).join(), /two suppliers/);
  assert.match(why({}, null), /no such variant/);
  assert.match(why({ Paper: undefined }), /missing/);
  assert.ok(RECORD_RE.test("docs/release/sample-print-2027-01-11.md"));
  for (const p of ["docs/release/sample-print-template.md", "../x/docs/release/sample-print-2027-01-11.md", "docs/release/sample-print-2027-01-11.md'; DROP"]) assert.equal(RECORD_RE.test(p), false, p);
});

test("the files sent: checked with the master verifier and against the sha256 in the record", async () => {
  const e = await checkSampleFiles({ ...GOOD }, { "Artwork file sha256": new URL("sample.approval.test.mjs", import.meta.url).pathname });
  assert.match(e.join(), /not a valid master \(not_png\)/);
  assert.match(e.join(), /the file is [0-9a-f]{64}/);
});

test("production config: open checkout needs the sample gate", () => {
  const base = { MAIL_TRANSPORT: "resend", CHECKOUT_ENABLED: "1" };
  assert.match(checkProductionVars(base).join(), /REQUIRE_SAMPLE_APPROVAL/);
  // Other checks may refuse this set of values as well; this one no longer does.
  assert.doesNotMatch(checkProductionVars({ ...base, REQUIRE_SAMPLE_APPROVAL: "1" }).join(), /REQUIRE_SAMPLE_APPROVAL/);
  assert.deepEqual(checkProductionVars({ MAIL_TRANSPORT: "resend" }), []);
});
