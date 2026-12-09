#!/usr/bin/env node
// Ledger reconciliation: generate, and rehearse on a disposable copy
// (REL-002, GeneratedArt/platform#23).
//
//   # 1. Generate the SQL from REL-609 observations (offline):
//   node scripts/reconcile_ledger.mjs generate --observations ../../docs/release/observations/<date>.json \
//        --out scripts/reconcile_prod_ledger.sql
//
//   # 2. Rehearse locally on a disposable copy of a database file. The input is
//   #    never modified; the copy lives in a temp dir and is deleted afterwards.
//   node scripts/reconcile_ledger.mjs rehearse --db <file.sqlite | export.sql>
//   node scripts/reconcile_ledger.mjs rehearse --synthetic --seed-policy skip   # CI: built from the repo's own SQL
//
// --seed-policy review|skip|apply decides what happens to absent migrations
// that write rows (0004 seeds demo users). Default review: blocked until the
// owner chooses.
//
// The rehearsal: count rows -> classify -> apply generated SQL -> apply every
// migration still missing from d1_migrations in order (what `wrangler d1
// migrations apply` would do) -> parity against a fresh apply, PRAGMA
// foreign_key_check, row counts against the baseline. Exit 0 only if all hold.
//
// The production copy itself (generatedart-prodcopy, inside the Cloudflare
// account) is rehearsed with the same SQL through wrangler; see
// docs/release/runbooks/d1-migrations.md. This tool never contacts Cloudflare.

import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expectedSteps, classifyLedger, snapshotFromDb, snapshotFromRows, listMigrationFiles } from "./lib/schema_snapshot.mjs";
import { buildReconcileSql } from "./lib/reconcile.mjs";
import { compareSnapshots, compareCounts } from "./verify_schema_parity.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(pkgDir, "migrations");

async function sqlite(file) {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(file);
}

function counts(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()) {
    if (/_(data|idx|config|docsize|content)$/.test(name) || name === "d1_migrations") continue;
    out[name] = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n);
  }
  return out;
}

function ledgerOf(db) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='d1_migrations'").get();
  return has ? db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map((r) => r.name) : [];
}

// The synthetic legacy state from the 2026-08-16 memory note: the ledger
// stops after 0001 because projects.license already existed. Built from the
// repository's own SQL with no rows copied from anywhere.
export async function buildSyntheticLegacy(file) {
  const db = await sqlite(file);
  db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
  db.exec(readFileSync(join(MIGRATIONS, "0001_init.sql"), "utf8"));
  db.exec("INSERT INTO d1_migrations (name) VALUES ('0001_init.sql')");
  db.exec("ALTER TABLE projects ADD COLUMN license TEXT NOT NULL DEFAULT 'CC-BY-NC-4.0'");
  db.exec(readFileSync(join(MIGRATIONS, "0003_user_profile_extras.sql"), "utf8"));
  db.exec("INSERT INTO users (address, handle, created_at, updated_at) VALUES ('0x0000000000000000000000000000000000000001', 'synthetic_one', 1950000000, 1950000000)");
  db.close();
}

export async function rehearse({ dbFile, synthetic, keep = false, now, seedPolicy = "review" }) {
  const dir = mkdtempSync(join(tmpdir(), "ga-prodcopy-"));
  const copy = join(dir, "copy.sqlite");
  try {
    if (synthetic) await buildSyntheticLegacy(copy);
    else if (/\.sql$/.test(dbFile)) {
      const db = await sqlite(copy);
      db.exec(readFileSync(dbFile, "utf8"));
      db.close();
    } else copyFileSync(dbFile, copy);

    const db = await sqlite(copy);
    const before = counts(db);
    const { steps, final } = await expectedSteps(MIGRATIONS);
    const rows = classifyLedger(steps, ledgerOf(db), snapshotFromDb(db), final);
    const { sql, plan, blocked } = buildReconcileSql(rows, snapshotFromDb(db), MIGRATIONS, { now, seedPolicy });
    const report = { classification: rows.map((r) => ({ migration: r.migration, status: r.status })), plan, blocked };
    if (blocked) {
      report.ok = false;
      report.reason = "reconciliation needs review; nothing applied";
      db.close();
      return report;
    }
    db.exec(sql);
    // What `wrangler d1 migrations apply` does: every file not in the ledger, in order.
    const applied = [];
    for (const f of listMigrationFiles(MIGRATIONS)) {
      if (ledgerOf(db).includes(f)) continue;
      db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f);
      applied.push(f);
    }
    report.applied_after_reconcile = applied;
    report.pending_after = listMigrationFiles(MIGRATIONS).filter((f) => !ledgerOf(db).includes(f));
    report.schema_diffs = compareSnapshots(final, snapshotFromDb(db));
    report.fk_violations = db.prepare("PRAGMA foreign_key_check").all().map((r) => `${r.table} -> ${r.parent}`);
    const after = counts(db);
    const diffs = compareCounts(before, after);
    // Under seedPolicy apply the owner chose to add rows: increases are
    // reported, decreases still fail. Otherwise every difference fails.
    const grew = (d) => {
      const m = /: (\d+) -> (\d+)$/.exec(d);
      return m && Number(m[2]) > Number(m[1]);
    };
    report.count_diffs = seedPolicy === "apply" ? diffs.filter((d) => !grew(d)) : diffs;
    report.expected_count_changes = seedPolicy === "apply" ? diffs.filter(grew) : [];
    report.counts_compared = Object.keys(before).length;
    report.sql = sql;
    db.close();
    report.ok = report.pending_after.length === 0 && report.schema_diffs.length === 0 && report.fk_violations.length === 0 && report.count_diffs.length === 0;
    return report;
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv) {
  const cmd = argv[0];
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  if (cmd === "generate") {
    const obs = JSON.parse(readFileSync(arg("--observations"), "utf8"));
    const by = Object.fromEntries((obs.observations || obs).map((o) => [o.id, o]));
    if (!by.d1_master?.ok || !by.d1_columns?.ok || !by.d1_ledger?.ok) {
      console.error("observations lack d1_master, d1_columns or d1_ledger: re-run prod_state_check.mjs with a read-only token (REL-609 #22)");
      process.exit(2);
    }
    const observed = snapshotFromRows(by.d1_master.result.rows, by.d1_columns.result.rows);
    const { steps, final } = await expectedSteps(MIGRATIONS);
    const rows = classifyLedger(steps, by.d1_ledger.result.names, observed, final);
    const { sql, plan, blocked } = buildReconcileSql(rows, observed, MIGRATIONS, { now: new Date().toISOString().replace("T", " ").slice(0, 19), seedPolicy: arg("--seed-policy") || "review" });
    if (arg("--out")) writeFileSync(arg("--out"), sql);
    console.log(JSON.stringify({ plan, blocked }, null, 2));
    process.exit(blocked ? 1 : 0);
  }
  if (cmd === "rehearse") {
    const report = await rehearse({ dbFile: arg("--db"), synthetic: argv.includes("--synthetic"), keep: argv.includes("--keep"), seedPolicy: arg("--seed-policy") || "review" });
    const { sql, ...rest } = report;
    console.log(JSON.stringify(rest, null, 2));
    process.exit(report.ok ? 0 : 1);
  }
  console.error("usage: reconcile_ledger.mjs generate --observations f [--out f] | rehearse (--db f | --synthetic)");
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.stack || e.message);
    process.exit(2);
  });
}
