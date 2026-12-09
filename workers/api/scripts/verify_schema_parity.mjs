#!/usr/bin/env node
// Schema parity, foreign keys and row counts (REL-002, GeneratedArt/platform#23).
//
//   node scripts/verify_schema_parity.mjs --expected fresh:migrations --actual sqlite:/tmp/copy.sqlite
//   node scripts/verify_schema_parity.mjs --expected fresh:migrations --actual d1:generatedart-prodcopy:remote
//   node scripts/verify_schema_parity.mjs --actual d1:DB:staging --counts-out before.json
//   node scripts/verify_schema_parity.mjs --expected fresh:migrations --actual d1:DB:staging --counts-baseline before.json
//
// Sources:
//   fresh:<dir>              in-memory apply of every NNNN_*.sql in <dir>
//   sqlite:<file>            a local SQLite file (e.g. a `wrangler d1 export` imported locally)
//   d1:<name|binding>:<env|remote|local>
//                            wrangler d1 execute, SELECT/PRAGMA only (same allow-list as the
//                            production probe); <env> = staging|production adds --env and --remote
// Compares table, column and type names, index and trigger names; runs
// PRAGMA foreign_key_check; compares per-table row counts with a baseline.
// Prints names and counts only. Exit 0 = parity, 1 = differences, 2 = usage.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expectedSteps, snapshotFromRows, MASTER_SQL, COLUMNS_SQL } from "./lib/schema_snapshot.mjs";
import { assertAllowed } from "./prod_state_check.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function compareSnapshots(expected, actual) {
  const diffs = [];
  for (const t of Object.keys(expected.tables)) {
    if (!actual.tables[t]) {
      diffs.push(`table ${t} missing`);
      continue;
    }
    const e = expected.tables[t].columns;
    const a = actual.tables[t].columns;
    for (const c of Object.keys(e)) {
      if (!a[c]) diffs.push(`column ${t}.${c} missing`);
      else if (a[c].type !== e[c].type) diffs.push(`column ${t}.${c} type ${a[c].type} != ${e[c].type}`);
    }
    for (const c of Object.keys(a)) if (!e[c]) diffs.push(`column ${t}.${c} not expected`);
  }
  for (const t of Object.keys(actual.tables)) if (!expected.tables[t]) diffs.push(`table ${t} not expected`);
  for (const i of expected.indexes) if (!actual.indexes.includes(i)) diffs.push(`index ${i} missing`);
  for (const i of actual.indexes) if (!expected.indexes.includes(i)) diffs.push(`index ${i} not expected`);
  for (const i of expected.triggers) if (!actual.triggers.includes(i)) diffs.push(`trigger ${i} missing`);
  for (const i of actual.triggers) if (!expected.triggers.includes(i)) diffs.push(`trigger ${i} not expected`);
  return diffs;
}

export function compareCounts(baseline, now) {
  const diffs = [];
  for (const [t, n] of Object.entries(baseline)) {
    if (!(t in now)) diffs.push(`${t}: table gone (was ${n})`);
    else if (now[t] !== n) diffs.push(`${t}: ${n} -> ${now[t]}`);
  }
  return diffs;
}

// A uniform reader: query(sql) -> rows. SELECT/PRAGMA only.
export async function openSource(spec) {
  const [kind, ...rest] = spec.split(":");
  if (kind === "fresh") {
    const { final } = await expectedSteps(resolve(pkgDir, rest.join(":") || "migrations"));
    return { snapshot: () => final, counts: () => null, fkCheck: () => [] };
  }
  if (kind === "sqlite") {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(rest.join(":"), { readOnly: true });
    return readerFor((sql) => db.prepare(sql).all());
  }
  if (kind === "d1") {
    const [name, where] = rest;
    const loc = where === "local" ? ["--local"] : where === "remote" ? ["--remote"] : ["--env", where, "--remote"];
    return readerFor((sql) => {
      const args = ["d1", "execute", name, ...loc, "--json", "--command", sql];
      assertAllowed({ kind: "wrangler", args });
      const r = spawnSync("npx", ["wrangler", ...args], { cwd: pkgDir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`wrangler d1 execute failed: ${(r.stderr || "").split("\n").filter(Boolean).slice(-1)[0]}`);
      const j = JSON.parse(r.stdout);
      return Array.isArray(j) && j[0] && j[0].results ? j[0].results : [];
    });
  }
  throw new Error(`unknown source ${spec}`);
}

function readerFor(query) {
  return {
    snapshot: () => snapshotFromRows(query(MASTER_SQL), query(COLUMNS_SQL)),
    counts: () => {
      const out = {};
      for (const { name } of query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name")) {
        if (/_(data|idx|config|docsize|content)$/.test(name)) continue;
        out[name] = Number(query(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`)[0].n);
      }
      return out;
    },
    fkCheck: () => query("PRAGMA foreign_key_check").map((r) => `${r.table} -> ${r.parent}`),
  };
}

export async function parity({ expected, actual, baseline }) {
  const exp = expected ? await openSource(expected) : null;
  const act = await openSource(actual);
  const report = { actual, expected: expected || null, schema_diffs: [], fk_violations: [], count_diffs: [] };
  const actSnap = act.snapshot();
  if (exp) report.schema_diffs = compareSnapshots(exp.snapshot(), actSnap);
  report.fk_violations = act.fkCheck();
  report.counts = act.counts();
  if (baseline) report.count_diffs = compareCounts(baseline, report.counts);
  report.ok = report.schema_diffs.length === 0 && report.fk_violations.length === 0 && report.count_diffs.length === 0;
  return report;
}

async function main(argv) {
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const actual = arg("--actual");
  if (!actual) {
    console.error("usage: verify_schema_parity.mjs --actual <source> [--expected <source>] [--counts-baseline f] [--counts-out f]");
    process.exit(2);
  }
  const baselineFile = arg("--counts-baseline");
  const report = await parity({ expected: arg("--expected"), actual, baseline: baselineFile ? JSON.parse(readFileSync(baselineFile, "utf8")) : null });
  if (arg("--counts-out")) writeFileSync(arg("--counts-out"), JSON.stringify(report.counts, null, 2) + "\n");
  console.log(JSON.stringify({ ...report, counts: Object.keys(report.counts || {}).length + " tables counted" }, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}
