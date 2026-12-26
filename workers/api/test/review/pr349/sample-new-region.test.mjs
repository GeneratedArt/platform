// Review of #348: a region row ADDED after the approval.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG, VARIANT_ID, commerceDb, loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";
import { approveSql } from "../../../scripts/approve_sample.mjs";
import { buildSql } from "../../../scripts/catalog_apply.mjs";
import { makeEnv } from "../../helpers/env.mjs";
import { caller } from "../../helpers/app.mjs";
const W = await loadCommerceWorker();
test("#348: a region with another supplier product, added by catalog_apply after the approval, is not for sale", async () => {
  const eu = { ...CATALOG, variant_regions: CATALOG.variant_regions.filter((r) => r.region === "EU") };
  const db = commerceDb({ catalog: eu });
  const env = makeEnv({ CONSUMER_DB: db, REQUIRE_SAMPLE_APPROVAL: "1" });
  const call = caller(W.default, env);
  const us = async () => (await call("GET", "/v1/catalog?country=US")).json.products[0].variants[0].available;
  db.raw.exec(approveSql(VARIANT_ID, "SYN-GICLEE-30X40-EU", "r", 1));
  console.log("US before the row:", await us());
  db.raw.exec(buildSql(CATALOG).join("\n"));
  console.log("after:", await us(), JSON.stringify(db.q("SELECT sample_approved_at a FROM variants")), JSON.stringify(db.q("SELECT region, supplier_sku, size_label FROM variant_regions")));
  assert.equal(await us(), false);
});
