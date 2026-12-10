#!/usr/bin/env node
// REL-213 (#87): fail CI if production opens live connect without a verification record.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { checkDisclosure, checkVerification } from "./lib/provider-verification.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(resolve(root, p), "utf8");
const errs = checkVerification({
  toml: read("workers/api/wrangler.toml"),
  record: JSON.parse(read("docs/release/provider-verification.json")),
  descriptor: read("workers/api/src/connect/providers/googleHealth.ts"),
  today: process.env.CHECK_DATE ?? new Date().toISOString().slice(0, 10),
});
// The disclosure is checked on the built page when a site build exists (--site _site), else on its source.
const record = JSON.parse(read("docs/release/provider-verification.json"));
const siteArg = process.argv.indexOf("--site");
const pageRel = record.providers?.google_health?.disclosure?.page ?? "";
const pagePath = siteArg > 0 ? resolve(root, process.argv[siteArg + 1], pageRel) : resolve(root, pageRel);
const disc = checkDisclosure({ toml: read("workers/api/wrangler.toml"), record, page: existsSync(pagePath) ? readFileSync(pagePath, "utf8") : null });
errs.push(...disc.errs);
for (const n of disc.notes) console.log(`note: ${n}`);
for (const e of errs) console.error(`error: ${e}`);
if (errs.length) process.exit(1);
console.log("provider verification guard ok (production connect stays invite-only unless an approved record exists)");
