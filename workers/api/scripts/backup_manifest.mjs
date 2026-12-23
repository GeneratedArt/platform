#!/usr/bin/env node
// Build or check a backup manifest (REL-605 #80).
//   node scripts/backup_manifest.mjs build  --export export.sql --out manifest.json [--database NAME --env ENV --started ISO]
//   node scripts/backup_manifest.mjs verify --export export.sql --manifest manifest.json --db sqlite:PATH|d1:NAME:ENV
// verify: the export matches the manifest's size and hash and holds every
// table its applied migrations create, and the imported database has exactly
// the manifest's per-table row counts. Prints counts and
// table names only, never row content.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, checkExportAgainstManifest, compareImport, exportCounts, SKIP_TABLE } from "./lib/backup.mjs";
import { openMemoryDb, snapshotFromDb } from "./lib/schema_snapshot.mjs";
import { openSource } from "./verify_schema_parity.mjs";

/** Tables the export should hold and does not. The manifest is built from the
 *  export, so it cannot show a table the export itself lost. The migrations
 *  the export lists as applied say which tables there must be. */
export async function missingTables(sql, migrationsDir) {
  const applied = sql.split("\n").flatMap((l) => (/^INSERT INTO\s+["`[]?d1_migrations\b/.test(l) ? (/'(\d{4}_[^']+\.sql)'/.exec(l)?.slice(1, 2) ?? []) : []));
  if (!applied.length) return ["the export lists no applied migration, so its tables cannot be checked"];
  const unknown = applied.filter((f) => !existsSync(join(migrationsDir, f)));
  if (unknown.length) return unknown.map((f) => `${f}: applied in the export, not in this checkout`);
  const db = await openMemoryDb();
  try {
    for (const f of applied.sort()) db.exec(readFileSync(join(migrationsDir, f), "utf8"));
    const got = new Set(exportCounts(sql).tables);
    return Object.keys(snapshotFromDb(db).tables).filter((t) => !SKIP_TABLE(t) && !got.has(t)).sort().map((t) => `${t}: missing from the export`);
  } finally {
    db.close();
  }
}

export async function verify({ exportFile, manifestFile, db, migrationsDir }) {
  const sql = readFileSync(exportFile, "utf8");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  const problems = checkExportAgainstManifest(sql, manifest);
  if (migrationsDir) problems.push(...(await missingTables(sql, migrationsDir)));
  const src = await openSource(db);
  const counts = src.counts();
  problems.push(...compareImport(manifest.table_row_counts, counts));
  return { problems, counts, manifest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  if (cmd === "build") {
    const sql = readFileSync(arg("--export"), "utf8");
    const now = new Date().toISOString();
    const m = buildManifest(sql, { started_at: arg("--started") || now, finished_at: now, database: arg("--database") || "CONSUMER_DB", environment: arg("--env") || "local" });
    writeFileSync(arg("--out"), JSON.stringify(m, null, 2) + "\n");
    console.log(`manifest: ${m.bytes} bytes, ${m.tables.length} tables, ${Object.values(m.table_row_counts).reduce((a, b) => a + b, 0)} rows`);
  } else if (cmd === "verify") {
    const r = await verify({ exportFile: arg("--export"), manifestFile: arg("--manifest"), db: arg("--db"), migrationsDir: join(dirname(fileURLToPath(import.meta.url)), "..", "migrations-consumer") });
    for (const [t, n] of Object.entries(r.manifest.table_row_counts)) console.log(`${t.padEnd(28)} manifest ${String(n).padStart(6)}  imported ${String(r.counts[t] ?? "-").padStart(6)}`);
    for (const p of r.problems) console.log(`PROBLEM ${p}`);
    console.log(r.problems.length ? "verify: FAIL" : "verify: OK (import matches manifest)");
    process.exit(r.problems.length ? 1 : 0);
  } else {
    console.error("usage: backup_manifest.mjs build|verify ...");
    process.exit(2);
  }
}
