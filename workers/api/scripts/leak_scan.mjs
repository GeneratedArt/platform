#!/usr/bin/env node
// Leak scan over a directory of captures (REL-510a #40; reused by REL-510b #82
// in staging).
//
//   node scripts/leak_scan.mjs --dir <captureDir> [--known test/leak/known_leaks.json] [--reserved] [--json]
//
// Prints the registry table (issue, output, kind), every finding with its
// capture and encoding, and exits 1 on an unexpected finding, a stale
// known-leak entry, or a registered output that was not captured.

import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scan, applyKnown } from "../test/leak/scan.mjs";
import { REGISTRY, captureAll } from "../test/leak/registry.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function runScan({ dir, knownFile, reserved = false }) {
  const { captures, missing } = captureAll(dir, { readFile: (p) => readFileSync(p, "latin1"), exists: existsSync });
  const known = knownFile && existsSync(knownFile) ? JSON.parse(readFileSync(knownFile, "utf8")).known : [];
  const findings = scan(captures, { includeReserved: reserved });
  const { unexpected, stale, expected } = applyKnown(findings, known);
  return { captures: captures.map((c) => ({ name: c.name, kind: c.kind, bytes: c.content.length })), missing, unexpected, stale, expected, ok: !unexpected.length && !stale.length && !missing.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const dir = arg("--dir");
  if (!dir) {
    console.error("usage: leak_scan.mjs --dir <captureDir> [--known file] [--reserved] [--json]");
    process.exit(2);
  }
  const r = runScan({ dir: resolve(dir), knownFile: resolve(arg("--known") || join(pkgDir, "test", "leak", "known_leaks.json")), reserved: argv.includes("--reserved") });
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    console.log("Leak-scan registry:");
    console.log("| Issue | Output | Kind |\n|---|---|---|");
    for (const e of REGISTRY) console.log(`| ${e.issue} | ${e.name} | ${e.kind} |`);
    for (const m of r.missing) console.log(`MISSING     ${m}`);
    for (const f of r.expected) console.log(`KNOWN       ${f.capture}: ${f.sentinel} (${f.encoding})`);
    for (const f of r.unexpected) console.log(`LEAK        ${f.capture} [${f.kind}]: ${f.sentinel} as ${f.encoding}`);
    for (const k of r.stale) console.log(`STALE KNOWN ${k.capture}: ${k.sentinel} no longer leaks; remove it from known_leaks.json`);
    console.log(`${r.captures.length} captures scanned; ${r.unexpected.length} unexpected, ${r.expected.length} known, ${r.stale.length} stale, ${r.missing.length} missing`);
  }
  process.exit(r.ok ? 0 : 1);
}
