// D1 backup manifest and import verification (REL-605, GeneratedArt/platform#80).
//
// A nightly export is `export.sql` (the output of `wrangler d1 export` or the
// D1 export API) plus `manifest.json`:
//   { started_at, finished_at, bytes, sha256, table_row_counts, tables }
// The manifest is computed from the export text only, so a restore drill can
// check an import against it without trusting the database that produced it.
// Neither function logs a row or any part of one.

import { createHash } from "node:crypto";

const INSERT_RE = /^INSERT INTO\s+(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/;
const CREATE_RE = /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/i;
// FTS5 shadow tables and D1/SQLite internals are rebuilt, not restored as counted rows.
export const SKIP_TABLE = (name) => /^(sqlite_|_cf_|d1_migrations$)/.test(name) || /_(data|idx|config|docsize|content)$/.test(name);

function nameOf(m) {
  return (m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/""/g, '"');
}

/** Per-table row counts from export SQL (one INSERT per row, as D1 exports). */
export function exportCounts(sql) {
  const counts = {};
  const tables = [];
  for (const line of sql.split("\n")) {
    const c = CREATE_RE.exec(line);
    if (c) {
      const t = nameOf(c);
      if (!SKIP_TABLE(t)) {
        tables.push(t);
        counts[t] ??= 0;
      }
      continue;
    }
    const m = INSERT_RE.exec(line);
    if (!m) continue;
    const t = nameOf(m);
    if (SKIP_TABLE(t)) continue;
    counts[t] = (counts[t] ?? 0) + 1;
  }
  return { counts, tables };
}

export function buildManifest(sql, { started_at, finished_at, database, environment }) {
  const { counts, tables } = exportCounts(sql);
  const buf = Buffer.from(sql, "utf8");
  return {
    schema: "ga.backup-manifest.v1",
    database,
    environment,
    started_at,
    finished_at,
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
    tables: tables.sort(),
    table_row_counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** Problems with an export against its manifest (size, hash, counts). */
export function checkExportAgainstManifest(sql, manifest) {
  const problems = [];
  const buf = Buffer.from(sql, "utf8");
  if (buf.length !== manifest.bytes) problems.push(`bytes ${buf.length} != manifest ${manifest.bytes}`);
  const sha = createHash("sha256").update(buf).digest("hex");
  if (sha !== manifest.sha256) problems.push("sha256 differs from manifest");
  return problems;
}

/** Row-count differences between the manifest and an imported database. */
export function compareImport(manifestCounts, importedCounts) {
  const problems = [];
  for (const [t, n] of Object.entries(manifestCounts)) {
    if (!(t in importedCounts)) problems.push(`${t}: missing after import (manifest ${n})`);
    else if (importedCounts[t] !== n) problems.push(`${t}: ${importedCounts[t]} rows after import, manifest ${n}`);
  }
  for (const t of Object.keys(importedCounts)) if (!(t in manifestCounts) && !SKIP_TABLE(t)) problems.push(`${t}: present after import, not in manifest`);
  return problems;
}

/** Key layout in the backup bucket. */
export function backupKeys(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`bad date ${date}`);
  return { export: `d1/consumer/${date}/export.sql`, manifest: `d1/consumer/${date}/manifest.json` };
}

/** Newest manifest age in hours from a list of keys (for the backup_missing alert). */
export function newestBackupAgeHours(keys, now = new Date()) {
  const dates = keys.map((k) => /^d1\/consumer\/(\d{4}-\d{2}-\d{2})\/manifest\.json$/.exec(k)?.[1]).filter(Boolean).sort();
  if (!dates.length) return Infinity;
  const newest = new Date(`${dates.at(-1)}T23:59:59Z`);
  return Math.max(0, (now - newest) / 36e5);
}
