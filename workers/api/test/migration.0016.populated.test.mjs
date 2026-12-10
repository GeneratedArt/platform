// REL-207 (#73), #260: migration 0016 arrives after main's 0017–0047 have run in production
// (0016 was stranded on #182's branch while main moved on). These tests apply it in that order to a
// populated synthetic database: first run, a replay of the file, down then up again, and the same
// final schema as an in-order build. Synthetic rows only; node:sqlite through the D1 shim.
// The real D1 runner (wrangler d1 --local, which records each file once in d1_migrations) is
// exercised by scripts/consumer_migrations_check.sh.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { D1Shim, consumerMigrationsDir, migrationFiles } from "./helpers/d1.mjs";

const M16 = "0016_connect_disconnect.sql";
const up16 = readFileSync(join(consumerMigrationsDir, M16), "utf8");
const down16 = readFileSync(join(consumerMigrationsDir, "down", "0016_connect_disconnect.down.sql"), "utf8");

/** Main's order in production: every consumer migration except 0016. */
function mainOnly() {
  const db = new D1Shim();
  for (const f of migrationFiles()) if (f !== M16) db.raw.exec(readFileSync(join(consumerMigrationsDir, f), "utf8"));
  return db;
}
function inOrder() {
  const db = new D1Shim();
  for (const f of migrationFiles()) db.raw.exec(readFileSync(join(consumerMigrationsDir, f), "utf8"));
  return db;
}

const T0 = 1_900_000_000;
/** Synthetic accounts, consent and connect attempts in every status, across four accounts (one attempt per account and provider). */
function populate(db) {
  const r = db.raw;
  const ins = (sql, ...a) => r.prepare(sql).run(...a);
  for (const [acc, kind] of [["acc_syn_a", "member"], ["acc_syn_b", "guest"], ["acc_syn_c", "member"], ["acc_syn_d", "guest"]]) {
    ins("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (?, ?, ?, ?)", acc, kind, T0, T0);
    ins("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)", `cp_${acc}`, acc, T0);
    ins(`INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at)
         VALUES (?, ?, 'make_artwork', 'given', 'synthetic-1', 'synthetic-hash', 'en-GB', 1, '[]', '{}', ?)`, `ce_${acc}`, `cp_${acc}`, T0);
  }
  const statuses = ["started", "returned", "exchanging", "granted", "denied", "error", "expired", "revoked"];
  statuses.forEach((st, i) => {
    const acc = ["acc_syn_a", "acc_syn_b", "acc_syn_c", "acc_syn_d"][i % 4]; // one attempt per account and provider
    ins(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, error_code, consent_event_id, created_at, expires_at, returned_at, granted_at, token_expires_at, revoked_at, revoke_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'hr sleep', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      `att_${i}`, acc, `sess_hash_${i}`, i < 4 ? "mock" : "google_health", `state_hash_${i}`, st, i % 3 ? "make" : "connections",
      ["granted", "revoked"].includes(st) ? "hr sleep" : null, st === "error" ? "provider_error" : null, `ce_${acc}`,
      T0 + i, T0 + 600 + i, st === "started" ? null : T0 + 10 + i, ["granted", "revoked"].includes(st) ? T0 + 20 + i : null,
      ["granted", "revoked"].includes(st) ? T0 + 3600 : null, st === "revoked" ? T0 + 30 : null, st === "revoked" ? "after_import" : null);
  });
}

const tables = (db) => db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
/** Every row of every table, in a stable order (some tables are WITHOUT ROWID). */
const dump = (db) => Object.fromEntries(tables(db).map((t) => [t, db.raw.prepare(`SELECT * FROM "${t}"`).all().map((x) => ({ ...x })).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)]));
const schema = (db) => db.raw.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((x) => ({ ...x }));
const cols = (db, t) => db.raw.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
const without = (rows, ...keys) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k))));

test("0016 after 0017–0047 on a populated database: every existing row unchanged, new columns empty, other tables untouched", () => {
  const db = mainOnly();
  populate(db);
  const before = dump(db);
  const schemaBefore = schema(db);
  assert.ok(before.connect_attempts.length === 8 && before.accounts.length === 4);
  assert.ok(!cols(db, "connect_attempts").includes("disconnected_at"));

  db.raw.exec(up16);

  const after = dump(db);
  for (const t of Object.keys(before)) {
    if (t === "connect_attempts") continue;
    assert.deepEqual(after[t], before[t], `${t} rows unchanged`);
  }
  assert.deepEqual(without(after.connect_attempts, "disconnected_at", "pieces_choice"), before.connect_attempts, "connect_attempts rows unchanged");
  assert.ok(after.connect_attempts.every((r) => r.disconnected_at === null && r.pieces_choice === null));
  assert.deepEqual(after.connection_events, []);
  // Only connect_attempts changed among the objects that existed.
  const changed = schema(db).filter((o) => !schemaBefore.some((b) => b.name === o.name && b.sql === o.sql));
  assert.deepEqual(changed.map((o) => o.name).sort(), ["connect_attempts", "connection_events", "connection_events_no_delete", "connection_events_no_update", "idx_connection_events_principal"]);
  // 0047's guard on connect_attempts still holds after the ALTER.
  assert.throws(() => db.raw.prepare("INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, consent_event_id, created_at, expires_at) VALUES ('x','acc_unlinked','s','mock','sx','started','make','hr','ce_acc_syn_a',1,2)").run(), /reserved_account/);
  assert.deepEqual(db.raw.prepare("PRAGMA foreign_key_check").all(), []);
});

test("0016's guards on populated data: append-only events, closed vocabularies, principal must exist and cannot be removed under an event", () => {
  const db = mainOnly();
  populate(db);
  db.raw.exec(up16);
  const ev = db.raw.prepare("INSERT INTO connection_events (id, principal_id, attempt_id, event_type, provider, choice, overridden, reason, created_at) VALUES (?, ?, ?, 'connection_revoked', 'mock', ?, 0, 'user_disconnect', ?)");
  ev.run("cev_1", "cp_acc_syn_a", "att_3", "keep", T0 + 100);
  assert.throws(() => ev.run("cev_2", "cp_acc_syn_a", "att_3", "keep", T0 + 101), /UNIQUE/, "one event per attempt");
  assert.throws(() => ev.run("cev_3", "cp_acc_syn_a", "att_5", "archive", T0 + 102), /CHECK/);
  assert.throws(() => ev.run("cev_4", "cp_missing", "att_7", "delete", T0 + 103), /FOREIGN KEY/);
  assert.throws(() => db.raw.exec("UPDATE connection_events SET choice='delete'"), /append-only/);
  assert.throws(() => db.raw.exec("DELETE FROM connection_events"), /append-only/);
  assert.throws(() => db.raw.exec("DELETE FROM consent_principals WHERE id='cp_acc_syn_a'"), /FOREIGN KEY/);
  db.raw.exec("UPDATE connect_attempts SET disconnected_at = 1900000200, pieces_choice = 'keep' WHERE id = 'att_3'");
  assert.equal(db.raw.prepare("SELECT pieces_choice FROM connect_attempts WHERE id='att_3'").get().pieces_choice, "keep");
});

test("replay: running 0016 again fails on its first statement and changes nothing (the runner records it once)", () => {
  const db = mainOnly();
  populate(db);
  db.raw.exec(up16);
  db.raw.exec("UPDATE connect_attempts SET disconnected_at = 1900000200, pieces_choice = 'delete' WHERE id = 'att_7'");
  const snap = [dump(db), schema(db)];
  db.raw.exec("BEGIN");
  assert.throws(() => db.raw.exec(up16), /duplicate column name: disconnected_at/);
  db.raw.exec("ROLLBACK");
  assert.deepEqual([dump(db), schema(db)], snap, "replay left data and schema as they were");
});

test("down then up on populated data: down restores main's exact schema and rows (minus the 0016 columns); up again is clean", () => {
  const db = mainOnly();
  populate(db);
  const schemaMain = schema(db);
  const rowsMain = dump(db);
  db.raw.exec(up16);
  db.raw.exec("INSERT INTO connection_events (id, principal_id, attempt_id, event_type, provider, choice, overridden, reason, created_at) VALUES ('cev_1','cp_acc_syn_b','att_7','connection_revoked','google_health','delete',0,'user_disconnect',1900000300)");
  db.raw.exec("UPDATE connect_attempts SET disconnected_at = 1900000300, pieces_choice = 'delete' WHERE id = 'att_7'");
  db.raw.exec(down16);
  assert.deepEqual(schema(db), schemaMain, "schema is main's again");
  assert.deepEqual(dump(db), rowsMain, "rows are main's again");
  db.raw.exec(up16);
  assert.deepEqual(dump(db).connection_events, []);
  assert.ok(cols(db, "connect_attempts").includes("pieces_choice"));
});

test("late apply and in-order apply end with the same schema", () => {
  const late = mainOnly();
  late.raw.exec(up16);
  const norm = (db) => schema(db).map((o) => `${o.type} ${o.name} ${o.sql}`).sort();
  assert.deepEqual(norm(late), norm(inOrder()));
});
