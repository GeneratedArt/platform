#!/usr/bin/env node
// Re-verify the A-graded Google cells of docs/release/provider-matrix.json
// against the discovery document. Usage:
//   node scripts/check_google_discovery.mjs --fetch      (needs health.googleapis.com)
//   node scripts/check_google_discovery.mjs path/to/discovery.json
// Exit 1 when a fact no longer holds. A newer revision with every fact intact
// exits 0 and says so: update the reference title, link_checked_on and change_log.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DISCOVERY_URL, checkDiscovery, citedRevision } from "./lib/google-discovery.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv[2];
if (!arg) { console.error("usage: check_google_discovery.mjs --fetch | <file>"); process.exit(2); }
const doc = arg === "--fetch"
  ? await (await fetch(DISCOVERY_URL)).json()
  : JSON.parse(readFileSync(arg, "utf8"));
const matrix = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const r = checkDiscovery(doc);
for (const x of r.results) console.log(`${x.ok ? "ok  " : "FAIL"} ${x.id} (${x.field})`);
const cited = citedRevision(matrix);
console.log(`discovery revision ${r.revision}; matrix cites ${cited}${r.revision === cited ? "" : " (differs: re-read and update the reference)"}`);
process.exit(r.ok ? 0 : 1);
