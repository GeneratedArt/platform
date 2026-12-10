// A consumer database migrated the way `wrangler d1 migrations apply` does
// it: each file run once and recorded in d1_migrations, and "apply" runs only
// the files the ledger does not list. Used where a test needs a populated
// database at an earlier migration and then the pending ones (REL-309 #77).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { D1Shim, consumerMigrationsDir, migrationFiles as files } from "./d1.mjs";

// The table wrangler creates (migrations_table default "d1_migrations").
const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

/** Apply every file the ledger does not list (optionally only up to `upTo`), recording each. */
export function applyPending(db, { dir = consumerMigrationsDir, upTo } = {}) {
  db.raw.exec(LEDGER_DDL);
  const done = new Set(db.raw.prepare("SELECT name FROM d1_migrations").all().map((r) => r.name));
  const applied = [];
  for (const f of files(dir)) {
    if (upTo && f > upTo) break;
    if (done.has(f)) continue;
    db.raw.exec(readFileSync(join(dir, f), "utf8"));
    db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f);
    applied.push(f);
  }
  return applied;
}

/** A fresh database migrated through `upTo` (inclusive), with its ledger. */
export function ledgerDb({ upTo } = {}) {
  const db = new D1Shim();
  applyPending(db, { upTo });
  return db;
}

export const ledgerNames = (db) => db.raw.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map((r) => r.name);
