#!/usr/bin/env node
// Render docs/release/decisions/second-provider.md (REL-211, #93). Usage: node scripts/render_second_provider.mjs [--stdout]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderRecord, validateRecord } from "./lib/second-provider.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const m = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const rec = JSON.parse(readFileSync(resolve(root, "docs/release/decisions/second-provider.json"), "utf8"));
const errs = validateRecord(rec, m);
if (errs.length) {
  console.error(errs.join("\n"));
  process.exit(1);
}
const md = renderRecord(m, rec);
const out = resolve(root, "docs/release/decisions/second-provider.md");
if (process.argv.includes("--stdout")) process.stdout.write(md);
else {
  writeFileSync(out, md);
  console.log(`wrote ${out}`);
}
