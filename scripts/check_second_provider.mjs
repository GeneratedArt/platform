#!/usr/bin/env node
// CI check for the second-provider decision record (REL-211, #93). Fails when the record is
// invalid, when a provider is chosen on evidence below grade A or without written terms
// answers, or when the Markdown differs from the generator. Lists the open items.
// --require-decision also fails while no decision is recorded (for the release gate, not PR CI).
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openItems, renderRecord, validateRecord } from "./lib/second-provider.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const m = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const recPath = resolve(root, "docs/release/decisions/second-provider.json");
const mdPath = resolve(root, "docs/release/decisions/second-provider.md");
const errs = [];
if (!existsSync(recPath)) errs.push("docs/release/decisions/second-provider.json missing");
const rec = errs.length ? null : JSON.parse(readFileSync(recPath, "utf8"));
if (rec) {
  errs.push(...validateRecord(rec, m));
  if (!errs.length) {
    if (!existsSync(mdPath)) errs.push("second-provider.md missing: run node scripts/render_second_provider.mjs");
    else if (readFileSync(mdPath, "utf8") !== renderRecord(m, rec)) errs.push("second-provider.md differs from the generator output: edit the JSON and re-run node scripts/render_second_provider.mjs");
  }
  for (const o of openItems(rec)) console.log(`open: ${o}`);
  if (process.argv.includes("--require-decision") && rec.decision?.status === "none_recorded") errs.push("no decision recorded (OWNER + COUNSEL)");
}
if (errs.length) {
  for (const e of errs) console.error(`::error file=docs/release/decisions/second-provider.json::${e}`);
  process.exit(1);
}
console.log(`second-provider record ok (decision: ${rec.decision.status})`);
