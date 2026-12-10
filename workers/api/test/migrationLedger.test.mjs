// #256 (#77): the migration ledger helper behaves like wrangler's d1_migrations
// ledger, and an accidental second schema setup fails loudly instead of being
// absorbed (the "table pieces already exists" class of main failure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMigrations, migrationFiles } from "./helpers/d1.mjs";
import { ledgerDb, applyPending, ledgerNames } from "./helpers/migrationLedger.mjs";
import { PROOFS_SQL } from "./fixtures/consumer/proofs_pieces.mjs";

test("ledger: every migration recorded once, in order; a rerun applies nothing", () => {
  const db = ledgerDb();
  assert.deepEqual(ledgerNames(db), migrationFiles());
  assert.deepEqual(applyPending(db), []);
  assert.equal(db.q("SELECT COUNT(*) n FROM d1_migrations")[0].n, migrationFiles().length);
});

test("ledger: upTo stops before a file; the next apply runs exactly the rest", () => {
  const db = ledgerDb({ upTo: "0046_zzz" });
  const all = migrationFiles();
  assert.ok(!ledgerNames(db).some((n) => n >= "0047_"));
  assert.deepEqual(applyPending(db), all.filter((n) => n >= "0047_"));
  assert.deepEqual(ledgerNames(db), all);
});

test("duplicate schema setup fails loudly: the old stand-in tables, a second full apply, or a ledgerless schema", () => {
  // The fixture that broke main: the stand-in proofs/pieces SQL over the real 0008-0010 tables.
  assert.throws(() => ledgerDb().raw.exec(PROOFS_SQL), /already exists/);
  // Applying the whole directory again over a ledger-migrated database.
  assert.throws(() => applyMigrations(ledgerDb()), /already exists/);
  // A schema applied without the ledger: the ledger cannot tell, so it refuses rather than skipping.
  const bare = ledgerDb({ upTo: "0000" });
  applyMigrations(bare);
  assert.throws(() => applyPending(bare), /already exists/);
});
