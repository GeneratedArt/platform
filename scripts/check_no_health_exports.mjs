#!/usr/bin/env node
// Guard: no health export or extract of one may be tracked in this repository (REL-209a, #30).
// Fails on tracked archives, export.xml / export_cda.xml, and on any tracked file whose content
// looks like an Apple Health export (a HealthData root with Record elements), except the
// generator and inspector sources that must name those strings.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const ALLOW = new Set([
  "scripts/fixtures/apple-export-fixture.mjs",
  "scripts/check_no_health_exports.mjs",
  "tools/apple-export-inspector/index.html",
]);
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const bad = [];
for (const f of files) {
  if (ALLOW.has(f)) continue;
  const base = f.split("/").pop().toLowerCase();
  if (base === "export.xml" || base === "export_cda.xml" || /^export.*\.zip$/.test(base) || base === "health connect.zip") { bad.push(`${f}: name of a health export`); continue; }
  if (/(^|\/)(apple_health_export|electrocardiograms|workout-routes)\//.test(f)) { bad.push(`${f}: path of a health export`); continue; }
  let size = 0;
  try { size = statSync(f).size; } catch { continue; }
  if (size > 50 * 1048576) continue; // large binaries are caught by name; skip reading
  if (!/\.(xml|csv|json|txt|gpx|tcx|md|html?)$/i.test(base)) continue;
  const head = readFileSync(f, "utf8").slice(0, 200000);
  if (/<HealthData[\s>]/.test(head) && /<Record\s[^>]*type="HK/.test(head)) bad.push(`${f}: content looks like an Apple Health export`);
}
if (bad.length) {
  for (const b of bad) console.error(`::error file=${b.split(":")[0]}::${b} (never commit a health export; see docs/release/spikes/REL-209a-apple-export.md)`);
  process.exit(1);
}
console.log(`no health exports tracked (${files.length} files checked)`);
