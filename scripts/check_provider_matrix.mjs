#!/usr/bin/env node
// CI check for the provider capability matrix (REL-201, #28).
// Fails when: the JSON is invalid; the rendered table differs from the generator output
// (hand edit); the Google row breaks the D1 rules; or the row behind a signed decision is
// stale or unreviewed. Usage: node scripts/check_provider_matrix.mjs [--today YYYY-MM-DD]
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDecisions, checkGoogleRow, renderMarkdown, validateMatrix } from "./lib/provider-matrix.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const today = arg("--today") ?? new Date().toISOString().slice(0, 10);
const m = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const errs = [...validateMatrix(m), ...checkGoogleRow(m)];

const mdPath = resolve(root, "docs/release/provider-matrix.md");
if (!existsSync(mdPath)) errs.push("docs/release/provider-matrix.md missing: run node scripts/render_provider_matrix.mjs");
else if (readFileSync(mdPath, "utf8") !== renderMarkdown(m)) errs.push("docs/release/provider-matrix.md differs from the generator output: edit the JSON and re-run node scripts/render_provider_matrix.mjs");

const decPath = resolve(root, "docs/release/decisions.json");
const decisions = existsSync(decPath) ? JSON.parse(readFileSync(decPath, "utf8")) : null;
const d = checkDecisions(m, decisions, today);
errs.push(...d.errs);
for (const n of d.notes) console.log(`note: ${n}`);

if (errs.length) {
  for (const e of errs) console.error(`::error file=docs/release/provider-matrix.json::${e}`);
  process.exit(1);
}
console.log(`provider matrix ok (${m.matrix_version}, checked ${today})`);
