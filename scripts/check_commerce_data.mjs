#!/usr/bin/env node
// REL-408 (#56): keeps the policy pages, their data and the server catalogue in step.
//
//  1. The shippable countries in _data/commerce.json equal the active
//     countries of every catalogue file in workers/api/catalog/.
//  2. Each policy page's <main data-policy> source hashes to the text_sha256
//     of its current version in _data/policies.json (an edit needs a version).
//     The hash also covers the _data/commerce.json values the text shows, so
//     changing a deadline or a country needs a new version too.
//  3. Retired claims never appear on the buying pages; 'tax included' or
//     'VAT included' appears there, and in the texts that checkout, the order
//     page and receipts write, only when docs/release/tax-registrations.md
//     lists a registration.
//  4. With --release: no owner_pending value, no draft policy, no page that
//     calls itself a draft, and no unset value that a page shows.
//
// Usage: node scripts/check_commerce_data.mjs [--release]

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const POLICY_PAGES = { sale_terms: "terms/index.html", returns: "returns/index.html", shipping: "shipping/index.html" };
export const BUYING_PAGES = ["terms/index.html", "returns/index.html", "shipping/index.html", "make/index.html", "orders/index.html", "orders/view/index.html", "checkout/index.html", "cart/index.html", "pieces/proof/index.html"];
export const BUYING_TEXTS = ["workers/api/client/lib/tax.ts", "workers/api/client/cart.ts", "workers/api/client/checkout.ts", "workers/api/client/checkout/model.ts", "workers/api/client/proof.ts", "workers/api/client/order-status.ts", "workers/api/src/orders/receipt.ts", "workers/api/src/orders/templates/order_receipt.ts"];
export const RETIRED = [/\binsured\b/i, /signature on delivery/i, /with a signature/i, /free returns/i, /\bTBD\b/, /Lorem/i, /CHF 000/, /nothing to add later/i, /paying twice is not possible/i];
// Also "includes tax", and a row: ["Tax", "Included …"], { label: "Tax", value: "Included …" } or a text that starts "Included in the …".
const TAX_CLAIM = /\b(VAT|tax)( is | |", "|", value: ")included\b|\bincludes (VAT|tax)\b|["`]Included in (the|every)\b/i;

export function policyBlock(html) {
  const m = /<main[^>]*\bdata-policy="[^"]+"[^>]*>([\s\S]*?)<\/main>/.exec(html);
  if (!m) return null;
  return m[0].replace(/\s+/g, " ").trim();
}

// The values a policy text shows: every top-level key of `commerce` it names.
const shownKeys = (html) => [...new Set([...html.matchAll(/\bcm\.([a-z_]+)/g)].map((m) => m[1]))].sort();
function shownValues(html, commerce) {
  return JSON.stringify(shownKeys(html).map((k) => [k, commerce[k] ?? null]), (k, v) => (k === "owner_pending" ? undefined : v));
}

export function policyHash(html, commerce) {
  const b = policyBlock(html);
  return b ? createHash("sha256").update(`${b}\n${shownValues(b, commerce)}`, "utf8").digest("hex") : null;
}

export function registrationsListed(md) {
  // A table row whose "registered" cell is yes.
  return md.split("\n").some((l) => /^\|[^|]+\|\s*yes\s*\|/i.test(l));
}

function pending(obj, path = "") {
  const out = [];
  if (obj && typeof obj === "object") {
    if (obj.owner_pending === true) out.push(path || "(root)");
    for (const [k, v] of Object.entries(obj)) if (k !== "owner_pending") out.push(...pending(v, path ? `${path}.${k}` : k));
  }
  return out;
}

// Paths of the values that are not set.
function unset(v, path) {
  if (v === null || v === undefined || v === "") return [path];
  return typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => unset(x, `${path}.${k}`)) : [];
}

export function check({ root = ROOT, release = false, termsVersion, read = (p) => readFileSync(join(root, p), "utf8") } = {}) {
  const errors = [];
  const commerce = JSON.parse(read("_data/commerce.json"));
  const policies = JSON.parse(read("_data/policies.json"));

  const ours = commerce.shippable_countries.list.map((c) => c.code).sort();
  const catDir = join(root, "workers/api/catalog");
  for (const f of readdirSync(catDir).filter((f) => f.endsWith(".json"))) {
    const cat = JSON.parse(read(`workers/api/catalog/${f}`));
    const theirs = cat.shippable_countries.filter((c) => c.active === 1).map((c) => c.country).sort();
    if (ours.join(",") !== theirs.join(",")) {
      errors.push(`countries differ: _data/commerce.json [${ours}] vs workers/api/catalog/${f} [${theirs}]`);
    }
  }

  for (const [kind, page] of Object.entries(POLICY_PAGES)) {
    const versions = (policies.versions ?? []).filter((v) => v.kind === kind);
    const current = versions.at(-1);
    if (!current) { errors.push(`${kind}: no registered version`); continue; }
    const seen = new Set();
    for (const v of versions) { if (seen.has(v.version)) errors.push(`${kind}: duplicate version ${v.version}`); seen.add(v.version); }
    const h = policyHash(read(page), commerce);
    if (!h) errors.push(`${page}: no <main data-policy> block`);
    else if (h !== current.text_sha256) errors.push(`${page}: text changed without a new version (sha256 ${h})`);
    if (release && /\bdraft\b/i.test(read(page))) errors.push(`${page}: the page still calls itself a draft`);
    if (release) for (const p of shownKeys(read(page)).flatMap((k) => unset(commerce[k], k))) errors.push(`${page}: shows ${p}, which is not set`);
    if (release && current.status !== "approved") errors.push(`${kind}: version ${current.version} is ${current.status}, not approved`);
    if (kind === "sale_terms" && termsVersion !== undefined && termsVersion !== current.version) errors.push(`TERMS_VERSION "${termsVersion}" is not the current terms version ${current.version}`);
  }

  const taxOk = registrationsListed(read("docs/release/tax-registrations.md"));
  for (const page of [...BUYING_PAGES, ...BUYING_TEXTS]) {
    if (!existsSync(join(root, page))) continue;
    const text = read(page);
    if (BUYING_PAGES.includes(page)) for (const re of RETIRED) if (re.test(text)) errors.push(`${page}: retired claim ${re}`);
    if (!taxOk && TAX_CLAIM.test(text)) errors.push(`${page}: says tax is included but no tax registration is recorded`);
  }

  if (release) for (const p of pending(commerce)) errors.push(`owner_pending: ${p}`);
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const errors = check({ release: process.argv.includes("--release") });
  for (const e of errors) console.error(`check_commerce_data: ${e}`);
  console.log(`check_commerce_data: ${errors.length} error(s)`);
  process.exit(errors.length ? 1 : 0);
}
