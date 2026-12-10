#!/usr/bin/env node
// Render docs/release/provider-matrix.md from docs/release/provider-matrix.json (REL-201, #28).
// Usage: node scripts/render_provider_matrix.mjs [--stdout]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown, validateMatrix } from "./lib/provider-matrix.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = resolve(root, "docs/release/provider-matrix.json");
const out = resolve(root, "docs/release/provider-matrix.md");
const m = JSON.parse(readFileSync(src, "utf8"));
const errs = validateMatrix(m);
if (errs.length) {
  console.error(errs.join("\n"));
  process.exit(1);
}
const md = renderMarkdown(m);
if (process.argv.includes("--stdout")) process.stdout.write(md);
else {
  writeFileSync(out, md);
  console.log(`wrote ${out}`);
  // The second-provider record (REL-211, #93) quotes matrix cells: keep it in step.
  await import("./render_second_provider.mjs");
}
