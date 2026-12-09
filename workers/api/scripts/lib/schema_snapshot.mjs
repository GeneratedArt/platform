// Schema snapshots and the migration-ledger diff (REL-609 #22, used by REL-002 #23).
//
// Pure functions plus one local applier. Nothing here talks to Cloudflare:
// the "observed" side comes from read-only probe output
// (scripts/prod_state_check.mjs) or from a local database, and the
// "expected" side is a fresh in-memory apply of workers/api/migrations.
//
// A snapshot is names and types only, never row content:
//   { tables: { [table]: { columns: { [col]: { type, notnull, pk } } } },
//     indexes: string[], triggers: string[] }

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const INTERNAL = /^(sqlite_|_cf_|d1_migrations$)/;

export const LEDGER_STATUSES = [
  "ledger_row_present",
  "schema_present_without_ledger_row",
  "absent",
  "drift",
  "unknown",
];

export function listMigrationFiles(dir) {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
}

export async function openMemoryDb() {
  // node:sqlite ships with Node 22 (prints an experimental warning only).
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(":memory:");
}

// The two statements the remote probe runs to read schema. SELECT only.
export const MASTER_SQL = "SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'";
export const COLUMNS_SQL =
  'SELECT m.name AS tbl, p.name AS name, p.type AS type, p."notnull" AS "notnull", p.pk AS pk ' +
  "FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'";

// Read a snapshot from any object exposing prepare(sql).all().
export function snapshotFromDb(db) {
  return snapshotFromRows(db.prepare(MASTER_SQL).all(), db.prepare(COLUMNS_SQL).all());
}

// Build a snapshot from flat rows, the shape the remote probe returns:
//   master: [{type, name, tbl_name}], columns: [{tbl, name, type, notnull, pk}]
export function snapshotFromRows(master, columns) {
  const snap = { tables: {}, indexes: [], triggers: [] };
  for (const m of master) {
    if (INTERNAL.test(m.name)) continue;
    if (m.type === "table") snap.tables[m.name] = { columns: {} };
    else if (m.type === "index") snap.indexes.push(m.name);
    else if (m.type === "trigger") snap.triggers.push(m.name);
  }
  for (const c of columns) {
    const t = snap.tables[c.tbl];
    if (!t) continue;
    t.columns[c.name] = {
      type: String(c.type || "").toUpperCase(),
      notnull: Number(c.notnull) ? 1 : 0,
      pk: Number(c.pk) || 0,
    };
  }
  // FTS5 shadow tables (x_data, x_idx, x_config, x_docsize, x_content) are
  // created implicitly; keep them out so the diff speaks in migration terms.
  for (const name of Object.keys(snap.tables)) {
    const m = /^(.+)_(data|idx|config|docsize|content)$/.exec(name);
    if (m && snap.tables[m[1]]) delete snap.tables[name];
  }
  snap.indexes.sort();
  snap.triggers.sort();
  return snap;
}

// What one migration adds, as the difference between two snapshots.
export function snapshotDelta(before, after) {
  const delta = { tables_created: [], columns_added: {}, indexes_created: [], triggers_created: [], tables_dropped: [] };
  for (const [name, t] of Object.entries(after.tables)) {
    if (!before.tables[name]) {
      delta.tables_created.push(name);
      continue;
    }
    const added = Object.keys(t.columns).filter((c) => !before.tables[name].columns[c]);
    if (added.length) delta.columns_added[name] = added;
  }
  for (const name of Object.keys(before.tables)) if (!after.tables[name]) delta.tables_dropped.push(name);
  delta.indexes_created = after.indexes.filter((i) => !before.indexes.includes(i));
  delta.triggers_created = after.triggers.filter((i) => !before.triggers.includes(i));
  return delta;
}

// Apply every migration in order to an in-memory database and record what
// each one adds. Returns { steps: [{migration, delta}], final }.
export async function expectedSteps(dir) {
  const db = await openMemoryDb();
  let prev = snapshotFromDb(db);
  const steps = [];
  for (const f of listMigrationFiles(dir)) {
    try {
      db.exec(readFileSync(join(dir, f), "utf8"));
    } catch (err) {
      db.close();
      throw new Error(`fresh apply failed at ${f}: ${err.message}`);
    }
    const next = snapshotFromDb(db);
    steps.push({ migration: f, delta: snapshotDelta(prev, next) });
    prev = next;
  }
  db.close();
  return { steps, final: prev };
}

function columnsOf(snap, table) {
  return snap.tables[table] ? snap.tables[table].columns : null;
}

// Classify each expected migration against an observed database.
//   ledger:   names in d1_migrations, or null when the ledger could not be read
//   observed: snapshot of the observed database
// Statuses (LEDGER_STATUSES):
//   ledger_row_present                 ledger has it and every object it adds is present
//   schema_present_without_ledger_row  objects present, ledger row missing
//   absent                             no ledger row and none of its objects present
//   drift                              partial objects, a type mismatch, extra columns,
//                                      or a ledger row whose objects are missing
//   unknown                            ledger unreadable and the schema alone cannot decide
// A migration that adds no object (seed rows, UPDATEs) is decided by the ledger alone.
export function classifyLedger(steps, ledger, observed, expectedFinal) {
  const ledgerKnown = ledger != null;
  const inLedger = new Set((ledger || []).map((n) => n.replace(/\.sql$/, "")));
  const rows = [];
  for (const { migration, delta } of steps) {
    const wanted = [];
    for (const t of delta.tables_created) wanted.push({ kind: "table", table: t });
    for (const [t, cols] of Object.entries(delta.columns_added)) for (const c of cols) wanted.push({ kind: "column", table: t, column: c });
    for (const i of delta.indexes_created) wanted.push({ kind: "index", name: i });
    for (const i of delta.triggers_created) wanted.push({ kind: "trigger", name: i });

    const missing = [];
    const differing = [];
    let present = 0;
    for (const w of wanted) {
      if (w.kind === "table") {
        const got = columnsOf(observed, w.table);
        if (!got) {
          missing.push(`table ${w.table}`);
          continue;
        }
        present++;
        const exp = columnsOf(expectedFinal, w.table) || {};
        for (const [c, def] of Object.entries(exp)) {
          // Columns a later migration adds are judged under that migration.
          const addedLater = steps.some((s) => s.migration > migration && (s.delta.columns_added[w.table] || []).includes(c));
          if (addedLater) continue;
          if (!got[c]) differing.push(`${w.table}.${c} missing`);
          else if (got[c].type !== def.type) differing.push(`${w.table}.${c} type ${got[c].type} != ${def.type}`);
        }
        for (const c of Object.keys(got)) if (!exp[c]) differing.push(`${w.table}.${c} not in migrations`);
      } else if (w.kind === "column") {
        const got = columnsOf(observed, w.table);
        if (!got || !got[w.column]) {
          missing.push(`column ${w.table}.${w.column}`);
          continue;
        }
        present++;
        const def = (columnsOf(expectedFinal, w.table) || {})[w.column];
        if (def && got[w.column].type !== def.type) differing.push(`${w.table}.${w.column} type ${got[w.column].type} != ${def.type}`);
      } else {
        const list = w.kind === "index" ? observed.indexes : observed.triggers;
        if (list.includes(w.name)) present++;
        else missing.push(`${w.kind} ${w.name}`);
      }
    }

    const hasRow = inLedger.has(migration.replace(/\.sql$/, ""));
    let status;
    if (wanted.length === 0) status = ledgerKnown ? (hasRow ? "ledger_row_present" : "absent") : "unknown";
    else if (present === wanted.length && differing.length === 0) {
      status = !ledgerKnown ? "unknown" : hasRow ? "ledger_row_present" : "schema_present_without_ledger_row";
    } else if (present === 0 && !hasRow) status = "absent";
    else status = "drift";
    rows.push({ migration, status, ledger_row: ledgerKnown ? hasRow : null, missing, differing });
  }
  return rows;
}
