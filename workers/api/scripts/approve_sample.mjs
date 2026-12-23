#!/usr/bin/env node
// REL-411 (#83): put one supplier product of a variant on sale after the owner
// approved its sample, or take the approval back. Each supplier product needs
// its own sample; regions that sell the same product share it. An explicit
// target is required.
//
//   ./scripts/approve_sample.sh --env staging --variant var_giclee_30x40 --record docs/release/sample-print-2027-01-15.md --yes
//   ./scripts/approve_sample.sh --env staging --variant var_giclee_30x40 --revoke [--sku <supplier SKU>] --yes
//
// The record must pass check_sample_record.mjs, must not be rejected, and must
// name this variant and the paper, size and supplier product in the database.
// --revoke without --sku takes back every product of the variant.
// Without --yes it prints the statement and stops.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSampleRecord } from "./check_sample_record.mjs";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(API, "..", "..");
export const RECORD_RE = /^docs\/release\/sample-print-\d{4}-\d{2}-\d{2}(-[a-z0-9]+)?\.md$/;

/** A size sold in inches is another sheet than the variant's: "12 × 16 in" is "305 x 406" mm. Otherwise null. */
export function inchSheet(label) {
  const m = /^(\d+(?:\.\d+)?)\s*[×x]\s*(\d+(?:\.\d+)?)\s*in$/.exec(label ?? "");
  return m ? `${Math.round(m[1] * 25.4)} x ${Math.round(m[2] * 25.4)}` : null;
}
/** What stops this record from approving a product. `row`: the variant; `skus`: its variant_regions rows. */
export function approvalErrors(text, row, skus) {
  const { errors, values: v } = checkSampleRecord(text);
  if (errors.length) return errors;
  if (v.Outcome === "rejected") errors.push("the owner rejected this sample");
  if (!row) return [...errors, "no such variant"];
  if (v["Variant id"] !== row.id) errors.push(`the record is about ${v["Variant id"]}`);
  if (v.Paper !== row.paper) errors.push("the paper in the record is not the variant's");
  if (v["Master size (px)"] !== `${row.master_px_w} x ${row.master_px_h}`) errors.push("the master size in the record is not the variant's");
  const sold = skus.filter((s) => s.supplier_sku === v["Supplier SKU"]);
  if (!sold.length) errors.push("the supplier SKU in the record is not one the variant sells");
  else if (new Set(sold.map((s) => s.supplier)).size > 1) errors.push("two suppliers use this SKU: the record does not say which was measured");
  const sheet = inchSheet(sold[0]?.size_label) ?? `${row.sheet_w_mm} x ${row.sheet_h_mm}`;
  if (v["Ordered sheet (mm)"] !== sheet) errors.push(`the sheet size in the record is not the one this product is sold as (${sheet})`);
  return errors;
}
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
export const approveSql = (id, sku, record, now) => `INSERT INTO sample_approvals (variant_id, supplier, supplier_sku, approved_at, record) SELECT DISTINCT variant_id, supplier, supplier_sku, ${now}, ${lit(record)} FROM variant_regions WHERE variant_id = ${lit(id)} AND supplier_sku = ${lit(sku)} ON CONFLICT (variant_id, supplier, supplier_sku) DO UPDATE SET approved_at = excluded.approved_at, record = excluded.record;`;
export const revokeSql = (id, sku) => `UPDATE sample_approvals SET approved_at = NULL WHERE variant_id = ${lit(id)}${sku ? ` AND supplier_sku = ${lit(sku)}` : ""};`;
/** Every region of the variant and whether its product is approved. */
export const statusSql = (id) => `SELECT r.region, r.supplier_sku, a.approved_at FROM variant_regions r LEFT JOIN sample_approvals a ON a.variant_id = r.variant_id AND a.supplier = r.supplier AND a.supplier_sku = r.supplier_sku WHERE r.variant_id = ${lit(id)} ORDER BY r.region;`;

function main() {
  const args = process.argv.slice(2);
  const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const die = (m, code = 2) => { console.error(`approve_sample: ${m}`); process.exit(code); };
  const env = opt("--env");
  const target = args.includes("--local") ? ["--local"] : env ? ["--env", env, "--remote"] : die("give --env <env> or --local");
  const id = opt("--variant") ?? "";
  if (!/^var_[a-z0-9_]+$/.test(id)) die("give --variant var_…");
  const d1 = (command) => JSON.parse(execFileSync(join(API, "node_modules", ".bin", "wrangler"), ["d1", "execute", "CONSUMER_DB", ...target, "--json", "--command", command], { cwd: API, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }))[0]?.results ?? [];
  const now = Math.floor(Date.now() / 1000);
  const revoke = args.includes("--revoke");
  let sku = opt("--sku"), sql;
  if (args.includes("--sku") && !(revoke && sku && !sku.startsWith("--"))) die("--sku <supplier SKU> goes with --revoke; an approval takes it from the record");
  if (revoke) sql = revokeSql(id, sku);
  else {
    const path = opt("--record") ?? die("give --record docs/release/sample-print-YYYY-MM-DD.md, or --revoke");
    const rel = relative(ROOT, resolve(process.env.INIT_CWD ?? process.cwd(), path)).replaceAll("\\", "/");
    if (!RECORD_RE.test(rel)) die(`the record must be docs/release/sample-print-YYYY-MM-DD.md, not ${rel}`);
    const text = readFileSync(join(ROOT, rel), "utf8");
    const errors = approvalErrors(text, d1(`SELECT * FROM variants WHERE id = ${lit(id)}`)[0], d1(`SELECT supplier, supplier_sku, size_label FROM variant_regions WHERE variant_id = ${lit(id)}`));
    for (const e of errors) console.error(`approve_sample: ${e}`);
    if (errors.length) process.exit(1);
    sku = checkSampleRecord(text).values["Supplier SKU"];
    sql = approveSql(id, sku, rel, now);
  }
  console.log(sql);
  if (!args.includes("--yes")) return console.log("approve_sample: nothing written; run again with --yes");
  d1(sql);
  const rows = d1(statusSql(id));
  for (const r of rows) console.log(`approve_sample: ${r.region} ${r.supplier_sku}: ${r.approved_at === null ? "no approved sample, not for sale" : "approved"}`);
  const mine = rows.filter((r) => !sku || r.supplier_sku === sku);
  if (!mine.length || mine.some((r) => (r.approved_at === null) !== revoke)) die("the approval did not change", 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
