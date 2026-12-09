// REL-408 (#56): policy pages, their data and the catalogue stay in step.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^countries differ/);
});

test("editing policy copy without a new version fails", () => {
  const errors = check({ read: withEdit({ "returns/index.html": (s) => s.replace("We will reprint it or refund it.", "We will reprint it.") }) });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /returns\/index.html: text changed without a new version/);
  // Whitespace-only edits do not count as a text change.
  assert.deepEqual(check({ read: withEdit({ "returns/index.html": (s) => s.replace("Refunds go back", "Refunds   go\n back") }) }), []);
});

test("retired claims and an unbacked tax claim fail on buying pages", () => {
  let errors = check({ read: withEdit({ "orders/index.html": (s) => s + "\nInsured delivery with a signature on delivery." }) });
  assert.ok(errors.some((e) => /insured/.test(e)) && errors.some((e) => /signature/.test(e)));
  errors = check({ read: withEdit({ "make/index.html": (s) => s + "\nPrices are VAT included." }) });
  assert.deepEqual(errors, ["make/index.html: says tax is included but no tax registration is recorded"]);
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
    assert.ok(policyHash(html), p);
  }
  assert.match(real("shipping/index.html"), /\{%- for c in cm\.shippable_countries\.list %\}\s*<li data-country="\{\{ c\.code \}\}">/);
  const nav = real("_data/ga_nav.yml");
  for (const u of ["/terms/", "/returns/", "/shipping/"]) assert.ok(nav.includes(`url: ${u}`), u);
  assert.ok(real("_includes/ga/policy-draft.html").includes("Draft · not approved"));
});
