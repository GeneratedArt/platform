#!/usr/bin/env node
// Fixture guard (REL-003, GeneratedArt/platform#24): only generated data may
// be committed as a test fixture.
//
//   node scripts/check_fixtures.mjs [repoRoot]
//
// For every tracked file under a directory named `fixtures/`:
//   - generator sources (*.mjs, *.js, *.ts, README.md) are allowed;
//   - any other file must be listed in a MANIFEST.json in the same directory
//     with {file, generator, seed, sha256, synthetic: true}, and its sha256
//     must match; when the row has `regenerate` (a node script path relative
//     to the repo, printing the file to stdout), the regenerated sha256 must
//     match too;
//   - names that look like a real export are refused outright: export.xml,
//     export_cda.xml, *.fit, *.fit.gz, *.zip, *.gpx.gz.
// Exit 0 clean, 1 violations.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = /\.(mjs|js|cjs|ts)$|(^|\/)README\.md$|(^|\/)MANIFEST\.json$/;
const FORBIDDEN = /(^|\/)(export\.xml|export_cda\.xml)$|\.fit$|\.fit\.gz$|\.zip$|\.gpx\.gz$/i;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}

export function checkFixtures(root, files = trackedFiles(root)) {
  const problems = [];
  const inFixtures = files.filter((f) => /(^|\/)fixtures\//.test(f));
  const manifests = new Map();
  const manifestFor = (dir) => {
    if (!manifests.has(dir)) {
      const p = join(root, dir, "MANIFEST.json");
      let rows = null;
      if (existsSync(p)) {
        try {
          const j = JSON.parse(readFileSync(p, "utf8"));
          rows = Array.isArray(j) ? j : j.files;
        } catch (e) {
          problems.push(`${dir}/MANIFEST.json: not valid JSON (${e.message})`);
          rows = [];
        }
      }
      manifests.set(dir, rows);
    }
    return manifests.get(dir);
  };
  for (const f of inFixtures) {
    if (FORBIDDEN.test(f)) {
      problems.push(`${f}: looks like a real export; fixtures must be generated (REL-003 #24)`);
      continue;
    }
    if (SOURCE.test(f)) continue;
    const dir = posix.dirname(f);
    const rows = manifestFor(dir);
    const row = rows && rows.find((r) => r.file === posix.basename(f));
    if (!row) {
      problems.push(`${f}: not listed in ${dir}/MANIFEST.json`);
      continue;
    }
    for (const k of ["generator", "seed", "sha256"]) if (row[k] === undefined) problems.push(`${f}: manifest row lacks ${k}`);
    if (row.synthetic !== true) problems.push(`${f}: manifest row must say synthetic: true`);
    const actual = sha256(readFileSync(join(root, f)));
    if (row.sha256 && row.sha256 !== actual) problems.push(`${f}: sha256 ${actual.slice(0, 12)} does not match manifest ${String(row.sha256).slice(0, 12)}`);
    if (row.regenerate) {
      const out = execFileSync(process.execPath, [join(root, row.regenerate), ...(row.args || [])], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
      if (sha256(out) !== actual) problems.push(`${f}: regenerating with ${row.regenerate} does not reproduce the committed file`);
    }
  }
  // Every manifest row must point at a tracked file.
  for (const [dir, rows] of manifests) for (const r of rows || []) if (!files.includes(posix.join(dir, r.file))) problems.push(`${dir}/MANIFEST.json lists ${r.file}, which is not tracked`);
  return { checked: inFixtures.length, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), ".."));
  const { checked, problems } = checkFixtures(root);
  for (const p of problems) console.error(`::error::${p}`);
  console.log(`${checked} fixture files checked; ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
