// REL-408 (#56), from the review of #351: what the release check says when only the status is set to approved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkProductionVars } from "../scripts/check_prod_config.mjs";
import { check, ROOT } from "../../../scripts/check_commerce_data.mjs";
const real = (p) => readFileSync(join(ROOT, p), "utf8");
const strip = (o) => { if (o && typeof o === "object") { delete o.owner_pending; Object.values(o).forEach(strip); } return o; };
const read = (p) => {
  if (p === "_data/policies.json") return real(p).replaceAll('"status": "draft"', '"status": "approved"');
  if (p === "_data/commerce.json") return JSON.stringify(strip(JSON.parse(real(p))));
  return real(p);
};
test("approved terms whose page still says 'this page is a draft ... nothing can be bought' do not open the checkout", () => {
  assert.match(real("terms/index.html"), /include ga\/policy-draft\.html/);
  assert.match(real("_includes/ga/policy-draft.html"), /not yet a contract and nothing can be bought/);
  const errors = checkProductionVars({ MAIL_TRANSPORT: "cloudflare", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", REQUIRE_SAMPLE_APPROVAL: "1" }, { commerceErrors: () => check({ release: true, termsVersion: "0.1.0-draft", read }) });
  assert.notDeepEqual(errors, []);
});
test("null seller, hold, claim window and law count as pending even when the flag was dropped", () => {
  assert.notDeepEqual(check({ release: true, read }), []);
});
