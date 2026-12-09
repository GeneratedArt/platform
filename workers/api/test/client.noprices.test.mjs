// REL-401 (#36): no price lives in client code or in the pages that used to
// carry one. Every amount a page shows comes from GET /v1/catalog.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { apiDir } from "./helpers/d1.mjs";

const repo = join(apiDir, "..", "..");
const clientDir = join(apiDir, "client");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

const CODES = "CHF|EUR|USD|GBP|AUD|CAD|JPY|SEK|NOK|DKK";
// A currency code or symbol followed by a digit. `$1` directly after a quote
// or backtick is a regex back-reference, not a price.
export const MONEY = new RegExp(`\\b(?:${CODES})\\s?\\d|[€£]\\s?\\d|(?<!["'\`\\w])\\$\\s?\\d`);
const PRICE_FIELD = /\bprice\s*:\s*\d/;
const CONSTANTS = /\b(GOLD_SURCHARGE|CASTING|LOOM)\b/;

function offences(text) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    // `$1` in a .replace() replacement string is a back-reference.
    const l = /\.replace\(/.test(line) ? line.replace(/\$\d/g, "") : line;
    if (MONEY.test(l) || PRICE_FIELD.test(l) || CONSTANTS.test(l)) out.push(`${i + 1}: ${line.trim().slice(0, 120)}`);
  });
  return out;
}

test("the money pattern catches prices and ignores back-references", () => {
  for (const s of ["CHF 780", "EUR1", "€ 12", "£4", "price: 180", " $5"]) assert.ok(MONEY.test(s) || PRICE_FIELD.test(s), s);
  for (const s of ['.replace(re, "$1")', "`$1`", "a.price", "price: amount", "CHF only"]) assert.ok(!MONEY.test(s) && !PRICE_FIELD.test(s), s);
});

test("no price constant in client source", () => {
  const bad = [];
  for (const f of walk(clientDir)) {
    for (const o of offences(readFileSync(f, "utf8"))) bad.push(`${relative(repo, f)}:${o}`);
  }
  assert.deepEqual(bad, []);
});

test("no price constant in the built make and objects bundles", () => {
  for (const b of ["ga-make.js", "ga-objects.js"]) {
    const text = readFileSync(join(repo, "assets", "js", b), "utf8");
    assert.ok(!PRICE_FIELD.test(text), `${b}: price field`);
    assert.ok(!/GOLD_SURCHARGE|\bCASTING\b|\bLOOM\b/.test(text), `${b}: constant`);
    assert.ok(!new RegExp(`\\b(?:${CODES})\\s?\\d|[€£]\\s?\\d`).test(text), `${b}: currency followed by digit`);
  }
});

test("object pages are labelled previews with no price and no disabled order button", () => {
  for (const page of ["objects/jewellery/index.html", "objects/cloth/index.html"]) {
    const html = readFileSync(join(repo, page), "utf8");
    assert.ok(html.includes("Preview · cannot be ordered"), `${page}: preview label`);
    assert.ok(!MONEY.test(html), `${page}: money`);
    assert.ok(!/<button[^>]*data-order[^>]*disabled/.test(html), `${page}: disabled order button`);
    assert.ok(!/data-price/.test(html), `${page}: price panel`);
  }
  for (const page of ["make/index.html", "objects/index.html"]) {
    const html = readFileSync(join(repo, page), "utf8");
    assert.deepEqual(offences(html), [], page);
  }
});

test("make page no longer calls any price indicative", () => {
  assert.ok(!/indicative/i.test(readFileSync(join(repo, "make/index.html"), "utf8")));
});

test("make step 05 computes no total in the browser", () => {
  const src = readFileSync(join(clientDir, "make.ts"), "utf8");
  const step5 = src.slice(src.indexOf("// ── step 5"), src.indexOf("// ── navigation"));
  assert.ok(step5.includes("set at the quote"));
  assert.ok(!/reduce\(/.test(step5), "a sum over items in step 05");
  assert.ok(!/amount_minor\s*[+*-]/.test(step5), "arithmetic on an amount");
  const lib = readFileSync(join(clientDir, "lib", "catalog.ts"), "utf8");
  assert.ok(!/amount_minor\s*[+*]/.test(lib), "catalog lib adds or multiplies amounts");
});
