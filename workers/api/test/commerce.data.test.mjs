// REL-408 (#56): policy pages, their data and the catalogue stay in step.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkProductionVars } from "../scripts/check_prod_config.mjs";
import { check, policyHash, registrationsListed, ROOT } from "../../../scripts/check_commerce_data.mjs";

const real = (p) => readFileSync(join(ROOT, p), "utf8");
const withEdit = (edits) => (p) => (p in edits ? edits[p](real(p)) : real(p));

test("the repository passes the non-release check", () => {
  assert.deepEqual(check(), []);
});

test("a release build fails while values are owner_pending or policies are drafts", () => {
  const errors = check({ release: true });
  assert.ok(errors.some((e) => e.startsWith("owner_pending: seller")));
  assert.ok(errors.some((e) => e.includes("sale_terms: version") && e.includes("draft")));
});

test("adding a country to one side only fails", () => {
  const errors = check({
    read: withEdit({
      "_data/commerce.json": (s) => {
        const j = JSON.parse(s);
        j.shippable_countries.list.push({ code: "AT", name: "Austria", duties_note_key: "inside_seller_customs_area" });
        return JSON.stringify(j);
      },
    }),
  });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^countries differ/);
  assert.match(errors[1], /^shipping\/index.html: text changed without a new version/, "the page lists the countries");
});

test("editing policy copy without a new version fails", () => {
  const errors = check({ read: withEdit({ "returns/index.html": (s) => s.replace("We will reprint it or refund it.", "We will reprint it.") }) });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /returns\/index.html: text changed without a new version/);
  // Whitespace-only edits do not count as a text change.
  assert.deepEqual(check({ read: withEdit({ "returns/index.html": (s) => s.replace("Refunds go back", "Refunds   go\n back") }) }), []);
});

test("changing a value a policy text shows needs a new version; one it does not show, or an approval flag, does not", () => {
  const edit = (f) => check({ read: withEdit({ "_data/commerce.json": (s) => { const j = JSON.parse(s); f(j); return JSON.stringify(j); } }) });
  assert.deepEqual(edit((j) => { j.damage_claim_window_days.value = 9; }).map((e) => e.split(":")[0]), ["returns/index.html"]);
  assert.deepEqual(edit((j) => { j.duties_notes.outside_seller_customs_area = "x"; }).map((e) => e.split(":")[0]), ["shipping/index.html"]);
  assert.deepEqual(edit((j) => { j._comment = "x"; j.governing_law.owner_pending = false; }), []);
});

test("production cannot open the checkout with draft terms, a pending owner value or another terms version", () => {
  const vars = { MAIL_TRANSPORT: "cloudflare", TERMS_VERSION: "9.9.9", REQUIRE_SAMPLE_APPROVAL: "1" };
  assert.deepEqual(checkProductionVars(vars), []);
  const errors = checkProductionVars({ ...vars, CHECKOUT_ENABLED: "1" }).join("\n");
  assert.match(errors, /owner_pending: seller/);
  assert.match(errors, /sale_terms: version .* is draft/);
  assert.match(errors, /TERMS_VERSION "9\.9\.9" is not the current terms version/);
  assert.deepEqual(checkProductionVars({ ...vars, CHECKOUT_ENABLED: "1" }, { commerceErrors: () => [] }), []);
});

test("retired claims and an unbacked tax claim fail on buying pages", () => {
  let errors = check({ read: withEdit({ "orders/index.html": (s) => s + "\nInsured delivery with a signature on delivery." }) });
  assert.ok(errors.some((e) => /insured/.test(e)) && errors.some((e) => /signature/.test(e)));
  errors = check({ read: withEdit({ "checkout/index.html": (s) => s + "\nThere is nothing to add later. Paying twice is not possible." }) });
  assert.equal(errors.length, 2, errors.join("\n"));
  errors = check({ read: withEdit({ "make/index.html": (s) => s + "\nPrices are VAT included." }) });
  assert.deepEqual(errors, ["make/index.html: says tax is included but no tax registration is recorded"]);
  // The proof page, and what checkout, the order page and receipts write: a sentence or a row.
  for (const [file, claim] of [
    ["pieces/proof/index.html", "<p>Tax included.</p>"],
    ["workers/api/client/checkout.ts", 'x = ["Tax", "Included in every price"];'],
    ["workers/api/client/checkout/model.ts", 'x = { label: "Tax", value: "Included in the amounts above" };'],
    ["workers/api/client/order-status.ts", 'x = "All tax is included.";'],
    ["workers/api/src/orders/receipt.ts", "x = `Total: 1 (tax included)`;"],
    ["workers/api/src/orders/templates/order_receipt.ts", 'x = "Total (tax included)";'],
    ["cart/index.html", "<p>The price includes tax.</p>"],
    ["workers/api/client/cart.ts", 'x = ["Tax", "Included"];'],
    ["workers/api/client/lib/tax.ts", "x = (i) => `Included in the ${i}`;"],
  ]) assert.deepEqual(check({ read: withEdit({ [file]: (s) => `${s}\n${claim}` }) }), [`${file}: says tax is included but no tax registration is recorded`]);
  errors = check({
    read: withEdit({
      "make/index.html": (s) => s + "\nPrices are VAT included.",
      "docs/release/tax-registrations.md": (s) => s + "\n| DE | yes | 2027-01-01 | owner | owner | yes |\n",
    }),
  });
  assert.deepEqual(errors, []);
  assert.equal(registrationsListed(real("docs/release/tax-registrations.md")), false);
});

test("policy pages: one h1, draft banner, footer links, countries rendered from data", () => {
  for (const p of ["terms/index.html", "returns/index.html", "shipping/index.html"]) {
    const html = real(p);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, p);
    assert.ok(html.includes("{% include ga/policy-draft.html %}"), p);
    assert.ok(policyHash(html, JSON.parse(real("_data/commerce.json"))), p);
  }
  assert.match(real("shipping/index.html"), /\{%- for c in cm\.shippable_countries\.list %\}\s*<li data-country="\{\{ c\.code \}\}">/);
  const nav = real("_data/ga_nav.yml");
  for (const u of ["/terms/", "/returns/", "/shipping/"]) assert.ok(nav.includes(`url: ${u}`), u);
  assert.ok(real("_includes/ga/policy-draft.html").includes("Draft · not approved"));
});
