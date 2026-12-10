#!/usr/bin/env node
// Re-verify the A-graded Google cells of docs/release/provider-matrix.json
// against the discovery document. Usage:
//   node scripts/check_google_discovery.mjs --fetch      (needs health.googleapis.com)
//   node scripts/check_google_discovery.mjs path/to/discovery.json
// Exit 1 when a fact no longer holds; exit 2 when no discovery document could be read. A newer revision with every fact intact
// exits 0 and says so: update the reference title, link_checked_on and change_log.
//
// Offline and live are not the same check:
//   - Offline (a file; CI, scripts/test/google-discovery.test.mjs). The stub from
//     scripts/lib/google-discovery-stub.mjs is built from the facts the matrix expects, so a pass
//     proves only that the checker reads each field, fails on each drift and exits 1 or 2
//     correctly. It says nothing about Google's current document. A saved copy of the real
//     document checks that copy, as of the day it was saved.
//   - Live (--fetch, a person with network to health.googleapis.com; not in CI). This is the only
//     run that re-verifies the A-graded cells and compares the revision with the one the matrix
//     cites. It fetches the public discovery document only, with no credential and no account.
//   - Neither run touches B or C cells (verification, quotas, terms). Those stay with OWNER (#28)
//     and REL-213 (#87).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DISCOVERY_URL, checkDiscovery, citedRevision } from "./lib/google-discovery.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv[2];
if (!arg) { console.error("usage: check_google_discovery.mjs --fetch | <file>"); process.exit(2); }
async function fetchDoc() {
  let res;
  try { res = await fetch(DISCOVERY_URL); } catch (e) { console.error(`could not reach ${DISCOVERY_URL}: ${e.message}`); process.exit(2); }
  if (!res.ok) { console.error(`${DISCOVERY_URL} answered ${res.status}; nothing was checked`); process.exit(2); }
  return res.json();
}
const doc = arg === "--fetch" ? await fetchDoc() : JSON.parse(readFileSync(arg, "utf8"));
if (!doc || typeof doc !== "object" || doc.kind !== "discovery#restDescription") { console.error("not a discovery document (kind is not discovery#restDescription); nothing was checked"); process.exit(2); }
const matrix = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const r = checkDiscovery(doc);
for (const x of r.results) console.log(`${x.ok ? "ok  " : "FAIL"} ${x.id} (${x.field})`);
const cited = citedRevision(matrix);
console.log(`discovery revision ${r.revision}; matrix cites ${cited}${r.revision === cited ? "" : " (differs: re-read and update the reference)"}`);
process.exit(r.ok ? 0 : 1);
