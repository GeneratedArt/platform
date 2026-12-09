#!/usr/bin/env node
// CI check for docs/release/provider-onboarding/*.md (REL-212, #31). Fails on structure
// errors and on any claimed progress or approval without evidence; lists open items.
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRecord, openItems, validateRecord } from "./lib/provider-onboarding.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "docs/release/provider-onboarding");
let failed = false;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".md"))) {
  const { record, raw } = loadRecord(join(dir, f));
  const errs = validateRecord(record, raw);
  for (const e of errs) console.error(`::error file=docs/release/provider-onboarding/${f}::${e}`);
  failed ||= errs.length > 0;
  const open = openItems(record);
  console.log(`${f}: ${errs.length ? "INVALID" : "valid"}; evidenced approvals: ${record.evidenced_approvals.length}; open items: ${open.length}`);
  for (const o of open) console.log(`  open: ${o}`);
}
process.exit(failed ? 1 : 0);
