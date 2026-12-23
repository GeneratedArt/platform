#!/usr/bin/env node
// REL-401 (#36): apply a reviewed catalogue file to CONSUMER_DB.
//
// A price change is a data change with a printed diff, not a migration.
// The file is the whole truth: rows missing from it are switched off
// (active = 0 / available = 0), never deleted, so orders that reference
// them keep resolving.
//
//   node scripts/catalog_apply.mjs --file catalog/catalog.staging.json --check
//   node scripts/catalog_apply.mjs --file catalog/catalog.staging.json --local
//   node scripts/catalog_apply.mjs --file catalog/catalog.staging.json --env staging   (remote)
//
// --check validates shape and completeness and exits non-zero on any error;
// nothing is written. Without --yes the remote mode prints the diff and stops.

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const TABLES = {
  products: { key: ["id"], cols: ["id", "slug", "name", "description", "kind", "tax_code", "active"], off: "active" },
  variants: {
    key: ["id"],
    cols: ["id", "product_id", "sku", "name", "paper", "aspect_w", "aspect_h", "master_px_w", "master_px_h", "safe_area_mm", "sheet_w_mm", "sheet_h_mm", "currency", "unit_amount_minor", "tax_behavior", "active", "sort"],
    off: "active",
  },
  variant_regions: { key: ["variant_id", "region"], cols: ["variant_id", "region", "supplier", "supplier_sku", "size_label", "unit_amount_minor", "available"], off: "available" },
  shippable_countries: { key: ["country"], cols: ["country", "region", "active", "postal_code_pattern", "region_required"], off: "active" },
  shipping_rates: {
    key: ["id"],
    cols: ["id", "variant_id", "country", "method", "amount_minor", "currency", "tracked", "delivery_days_min", "delivery_days_max", "active"],
    off: "active",
  },
};
// Parents first, so foreign keys resolve.
const ORDER = ["products", "variants", "variant_regions", "shippable_countries", "shipping_rates"];

const isInt = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === "string" && v.length > 0;

export function validateCatalog(data) {
  const errors = [];
  for (const t of ORDER) {
    if (!Array.isArray(data?.[t])) {
      errors.push(`${t} must be an array`);
      continue;
    }
    const seen = new Set();
    for (const [i, row] of data[t].entries()) {
      const k = TABLES[t].key.map((c) => row[c]).join("|");
      if (seen.has(k)) errors.push(`${t}[${i}]: duplicate key ${k}`);
      seen.add(k);
      for (const c of TABLES[t].cols) {
        if (!(c in row) && !["description", "postal_code_pattern", "delivery_days_min", "delivery_days_max", "sort", "region_required"].includes(c) && !(t === "shipping_rates" && c === "variant_id") && !(t === "variant_regions" && c === "unit_amount_minor")) {
          errors.push(`${t}[${i}]: missing ${c}`);
        }
      }
      for (const extra of Object.keys(row)) {
        if (!TABLES[t].cols.includes(extra)) errors.push(`${t}[${i}]: unknown field ${extra}`);
      }
    }
  }
  if (errors.length) return errors;
  for (const v of data.variants) {
    if (!isInt(v.unit_amount_minor) || v.unit_amount_minor <= 0) errors.push(`variant ${v.id}: unit_amount_minor must be a positive integer`);
    if (![v.sheet_w_mm, v.sheet_h_mm].every((x) => isInt(x) && x > 0)) errors.push(`variant ${v.id}: sheet_w_mm and sheet_h_mm must be positive integers`);
    else {
      // The master covers the sheet, so both have one shape (1 mm of rounding).
      if (Math.abs((v.sheet_w_mm * v.master_px_h) / v.master_px_w - v.sheet_h_mm) > 1) errors.push(`variant ${v.id}: the sheet and the master have different proportions`);
      if (v.safe_area_mm * 2 >= Math.min(v.sheet_w_mm, v.sheet_h_mm)) errors.push(`variant ${v.id}: safe_area_mm leaves no room on the sheet`);
    }
    if (v.tax_behavior !== "inclusive") errors.push(`variant ${v.id}: tax_behavior must be inclusive (D8)`);
    if (!/^[A-Z]{3}$/.test(v.currency)) errors.push(`variant ${v.id}: currency must be ISO 4217 upper case`);
    if (!data.products.some((p) => p.id === v.product_id)) errors.push(`variant ${v.id}: unknown product ${v.product_id}`);
  }
  for (const r of data.shipping_rates) {
    if (r.tracked !== 1) errors.push(`rate ${r.id}: tracked shipping only (D7)`);
    if (!isInt(r.amount_minor) || r.amount_minor < 0) errors.push(`rate ${r.id}: amount_minor must be a non-negative integer`);
    if (!/^[A-Z]{3}$/.test(r.currency)) errors.push(`rate ${r.id}: bad currency`);
    if ((r.variant_id ?? null) !== null && !data.variants.some((v) => v.id === r.variant_id)) errors.push(`rate ${r.id}: unknown variant ${r.variant_id}`);
  }
  for (const c of data.shippable_countries) {
    if (!/^[A-Z]{2}$/.test(c.country)) errors.push(`country ${c.country}: must be alpha-2 upper case`);
    if (c.postal_code_pattern) {
      try { new RegExp(c.postal_code_pattern); } catch { errors.push(`country ${c.country}: bad postal_code_pattern`); }
    }
  }
  for (const r of data.variant_regions) {
    if (!data.variants.some((v) => v.id === r.variant_id)) errors.push(`variant_region ${r.variant_id}/${r.region}: unknown variant`);
    if (!isStr(r.supplier_sku) || !isStr(r.size_label)) errors.push(`variant_region ${r.variant_id}/${r.region}: supplier_sku and size_label required`);
    if ((r.unit_amount_minor ?? null) !== null && !(isInt(r.unit_amount_minor) && r.unit_amount_minor > 0)) errors.push(`variant_region ${r.variant_id}/${r.region}: unit_amount_minor must be a positive integer`);
  }
  return errors;
}

// The rules --check enforces on top of shape: an active variant is sellable in
// every active country's region, and every active country has a tracked rate
// in the variant's currency.
export function checkCompleteness(data) {
  const errors = [];
  const activeProducts = new Set(data.products.filter((p) => p.active === 1).map((p) => p.id));
  const variants = data.variants.filter((v) => v.active === 1 && activeProducts.has(v.product_id));
  if (variants.length === 0) errors.push("no active variant: GET /v1/catalog would answer 503 catalog_unconfigured");
  const countries = data.shippable_countries.filter((c) => c.active === 1);
  if (countries.length === 0) errors.push("no active shippable country");
  const currencies = new Set(variants.map((v) => v.currency));
  if (currencies.size > 1) errors.push(`active variants use more than one currency: ${[...currencies].join(", ")}`);
  for (const v of variants) {
    for (const c of countries) {
      const r = data.variant_regions.find((x) => x.variant_id === v.id && x.region === c.region && x.available === 1);
      if (!r) errors.push(`variant ${v.id} has no available region row for ${c.country} (region ${c.region})`);
    }
  }
  const rates = data.shipping_rates.filter((r) => r.active === 1 && r.tracked === 1);
  for (const v of variants) {
    // The rule of src/db/catalog.ts rateFor: own rates, switched off ones
    // included, else the general ones. A rate dropped from the file stays in
    // the database switched off, so such a size keeps needing its own.
    const own = data.shipping_rates.some((r) => r.variant_id === v.id);
    for (const c of countries) {
      const ok = rates.some((r) => (r.variant_id ?? null) === (own ? v.id : null) && r.country === c.country && r.currency === v.currency);
      if (!ok) errors.push(`active country ${c.country} has no active tracked shipping rate in the catalogue currency${own ? ` for ${v.id}, which has rates of its own` : ""}`);
    }
  }
  return errors;
}

const lit = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

// Idempotent statements: upsert every row, switch off rows not in the file.
// `tables` is for tests that build a database from before a later migration.
export function buildSql(data, now = Math.floor(Date.now() / 1000), tables = TABLES) {
  const out = [];
  for (const t of ORDER) {
    const { key, cols, off } = tables[t];
    const stamp = t === "products" ? ["created_at", "updated_at"] : t === "variants" ? ["updated_at"] : [];
    for (const row of data[t]) {
      const names = [...cols, ...stamp];
      const values = [...cols.map((c) => lit(row[c] ?? (c === "sort" || c === "region_required" ? 0 : null))), ...stamp.map(() => String(now))];
      const updates = [...cols.filter((c) => !key.includes(c)), ...(stamp.includes("updated_at") ? ["updated_at"] : [])]
        .map((c) => `${c} = excluded.${c}`)
        .join(", ");
      out.push(`INSERT INTO ${t} (${names.join(", ")}) VALUES (${values.join(", ")}) ON CONFLICT(${key.join(", ")}) DO UPDATE SET ${updates};`);
    }
    const keep = data[t].map((row) => `(${key.map((c) => lit(row[c])).join(", ")})`);
    const keyExpr = key.length === 1 ? key[0] : `(${key.join(", ")})`;
    const where = keep.length
      ? `${key.length === 1 ? keyExpr : `${keyExpr}`} NOT IN (${key.length === 1 ? data[t].map((r) => lit(r[key[0]])).join(", ") : `VALUES ${keep.join(", ")}`})`
      : "1 = 1";
    out.push(`UPDATE ${t} SET ${off} = 0 WHERE ${where};`);
  }
  return out;
}

const rowKey = (t, row) => TABLES[t].key.map((c) => row[c]).join("|");

// current: same shape as the file, read back from the database.
export function diffCatalog(current, next) {
  const lines = [];
  for (const t of ORDER) {
    const cur = new Map((current[t] ?? []).map((r) => [rowKey(t, r), r]));
    const nxt = new Map((next[t] ?? []).map((r) => [rowKey(t, r), r]));
    for (const [k, r] of nxt) {
      const was = cur.get(k);
      if (!was) { lines.push(`+ ${t} ${k}`); continue; }
      for (const c of TABLES[t].cols) {
        const a = was[c] ?? null, b = r[c] ?? null;
        if (a !== b) lines.push(`~ ${t} ${k} ${c}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      }
    }
    for (const [k, r] of cur) {
      if (!nxt.has(k) && r[TABLES[t].off] === 1) lines.push(`- ${t} ${k} (${TABLES[t].off} -> 0)`);
    }
  }
  return lines;
}

function wrangler(args) {
  const bin = join(API_DIR, "node_modules", ".bin", "wrangler");
  return execFileSync(bin, ["d1", ...args], { cwd: API_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function readCurrent(target) {
  const out = {};
  for (const t of ORDER) {
    const json = wrangler(["execute", "CONSUMER_DB", ...target, "--json", "--command", `SELECT ${TABLES[t].cols.join(", ")} FROM ${t}`]);
    out[t] = JSON.parse(json)[0]?.results ?? [];
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const get = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const file = get("--file");
  if (!file) { console.error("catalog_apply: --file is required"); process.exit(2); }
  const data = JSON.parse(readFileSync(resolve(file), "utf8"));
  const errors = [...validateCatalog(data), ...(validateCatalog(data).length ? [] : checkCompleteness(data))];
  for (const e of errors) console.error(`catalog_apply: ${e}`);
  if (errors.length) process.exit(1);
  if (args.includes("--check")) { console.log("catalog_apply: check passed"); return; }

  const env = get("--env");
  const target = args.includes("--local") ? ["--local"] : env ? ["--env", env, "--remote"] : null;
  if (!target) { console.error("catalog_apply: give --check, --local or --env <env>"); process.exit(2); }
  const diff = diffCatalog(readCurrent(target), data);
  console.log(diff.length ? diff.join("\n") : "catalog_apply: no change");
  if (!diff.length) return;
  if (env && !args.includes("--yes")) { console.log("catalog_apply: re-run with --yes to apply"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ga-catalog-"));
  const sqlFile = join(dir, "catalog.sql");
  writeFileSync(sqlFile, buildSql(data).join("\n") + "\n");
  wrangler(["execute", "CONSUMER_DB", ...target, "--file", sqlFile]);
  console.log("catalog_apply: applied");
}

if (import.meta.url === `file://${process.argv[1]}`) main();
