#!/usr/bin/env node
// REL-411 (#83): put a variant on sale after the owner approved its sample,
// or take the approval back. An explicit target is required.
//
//   ./scripts/approve_sample.sh --env staging --variant var_giclee_30x40 --record docs/release/sample-print-2027-01-15.md --yes
//   ./scripts/approve_sample.sh --env staging --variant var_giclee_30x40 --revoke --yes
//
// The record must pass check_sample_record.mjs, must not be rejected, and must
// name this variant and the paper, size and supplier product in the database.
// Without --yes it prints the statement and stops.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSampleRecord } from "./check_sample_record.mjs";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(API, "..", "..");
export const RECORD_RE = /^docs\/release\/sample-print-\d{4}-\d{2}-\d{2}(-[a-z0-9]+)?\.md$/;

/** What stops this record from approving this variant. `row`: the variant; `skus`: its supplier products. */
export function approvalErrors(text, row, skus) {
  const { errors, values: v } = checkSampleRecord(text);
  if (errors.length) return errors;
  if (v.Outcome === "rejected") errors.push("the owner rejected this sample");
  if (!row) return [...errors, "no such variant"];
  if (v["Variant id"] !== row.id) errors.push(`the record is about ${v["Variant id"]}`);
  if (v.Paper !== row.paper) errors.push("the paper in the record is not the variant's");
  if (v["Master size (px)"] !== `${row.master_px_w} x ${row.master_px_h}`) errors.push("the master size in the record is not the variant's");
  if (v["Ordered sheet (mm)"] !== `${row.sheet_w_mm} x ${row.sheet_h_mm}`) errors.push("the sheet size in the record is not the variant's");
  if (!skus.some((s) => s.supplier_sku === v["Supplier SKU"])) errors.push("the supplier SKU in the record is not one the variant sells");
  return errors;
}
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
export const approveSql = (id, record, now) => `UPDATE variants SET sample_approved_at = ${now}, sample_record = ${lit(record)}, updated_at = ${now} WHERE id = ${lit(id)};`;
export const revokeSql = (id, now) => `UPDATE variants SET sample_approved_at = NULL, updated_at = ${now} WHERE id = ${lit(id)};`;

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
  let sql;
  if (args.includes("--revoke")) sql = revokeSql(id, now);
  else {
    const path = opt("--record") ?? die("give --record docs/release/sample-print-YYYY-MM-DD.md, or --revoke");
    const rel = relative(ROOT, resolve(process.env.INIT_CWD ?? process.cwd(), path)).replaceAll("\\", "/");
    if (!RECORD_RE.test(rel)) die(`the record must be docs/release/sample-print-YYYY-MM-DD.md, not ${rel}`);
    const errors = approvalErrors(readFileSync(join(ROOT, rel), "utf8"), d1(`SELECT * FROM variants WHERE id = ${lit(id)}`)[0], d1(`SELECT supplier_sku FROM variant_regions WHERE variant_id = ${lit(id)}`));
    for (const e of errors) console.error(`approve_sample: ${e}`);
    if (errors.length) process.exit(1);
    sql = approveSql(id, rel, now);
  }
  console.log(sql);
  if (!args.includes("--yes")) return console.log("approve_sample: nothing written; run again with --yes");
  d1(sql);
  const row = d1(`SELECT sample_approved_at FROM variants WHERE id = ${lit(id)}`)[0];
  if (!row || (row.sample_approved_at === null) !== args.includes("--revoke")) die("the row did not change", 1);
  console.log(args.includes("--revoke") ? "approve_sample: approval removed" : "approve_sample: approved");
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
