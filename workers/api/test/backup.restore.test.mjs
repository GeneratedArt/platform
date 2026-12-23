// Backup manifest, import verification and storage rules (REL-605 #80).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { exportCounts, buildManifest, checkExportAgainstManifest, compareImport, backupKeys, newestBackupAgeHours } from "../scripts/lib/backup.mjs";
import { verify, missingTables } from "../scripts/backup_manifest.mjs";
import { intendedRules, compareRules } from "../scripts/check_storage_rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");

const EXPORT = [
  "PRAGMA defer_foreign_keys=TRUE;",
  'CREATE TABLE accounts (id TEXT PRIMARY KEY, kind TEXT NOT NULL);',
  'INSERT INTO "accounts" ("id","kind") VALUES(\'a_1\',\'guest\');',
  'INSERT INTO "accounts" ("id","kind") VALUES(\'a_2\',\'member\');',
  'CREATE TABLE "sessions" (id TEXT PRIMARY KEY, account_id TEXT);',
  'INSERT INTO "sessions" ("id","account_id") VALUES(\'s_1\',\'a_1\');',
  "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT);",
  "INSERT INTO d1_migrations VALUES(1,'0001_meta.sql');",
  "CREATE TABLE empty_one (x INTEGER);",
].join("\n");

test("export counts: one INSERT per row, quoted names, internals skipped, empty tables kept", () => {
  const { counts, tables } = exportCounts(EXPORT);
  assert.deepEqual(counts, { accounts: 2, sessions: 1, empty_one: 0 });
  assert.deepEqual(tables.sort(), ["accounts", "empty_one", "sessions"]);
});

test("manifest: size, sha256 and counts; a changed export is detected", () => {
  const m = buildManifest(EXPORT, { started_at: "2026-12-09T02:00:00Z", finished_at: "2026-12-09T02:00:05Z", database: "CONSUMER_DB", environment: "staging" });
  assert.equal(m.bytes, Buffer.byteLength(EXPORT));
  assert.match(m.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(checkExportAgainstManifest(EXPORT, m), []);
  assert.equal(checkExportAgainstManifest(EXPORT + "\n", m).length, 2);
  assert.ok(!JSON.stringify(m).includes("a_1"), "the manifest carries no row content");
});

test("verify: importing the export into a fresh database matches the manifest; a lost row fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ga-backup-"));
  writeFileSync(join(dir, "export.sql"), EXPORT);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(buildManifest(EXPORT, { started_at: "x", finished_at: "y" })));
  const db = new DatabaseSync(join(dir, "restored.sqlite"));
  db.exec(EXPORT);
  db.close();
  const ok = await verify({ exportFile: join(dir, "export.sql"), manifestFile: join(dir, "manifest.json"), db: `sqlite:${join(dir, "restored.sqlite")}` });
  assert.deepEqual(ok.problems, []);
  const db2 = new DatabaseSync(join(dir, "restored.sqlite"));
  db2.exec("DELETE FROM sessions");
  db2.close();
  const bad = await verify({ exportFile: join(dir, "export.sql"), manifestFile: join(dir, "manifest.json"), db: `sqlite:${join(dir, "restored.sqlite")}` });
  assert.deepEqual(bad.problems, ["sessions: 0 rows after import, manifest 1"]);
  assert.deepEqual(compareImport({ a: 1 }, { a: 1, extra: 0 }), ["extra: present after import, not in manifest"]);
});

test("verify: an export that lost a table fails, although its manifest agrees with it", async () => {
  const dir = join(here, "..", "migrations-consumer");
  const db = new DatabaseSync(":memory:");
  const applied = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  for (const f of applied) db.exec(readFileSync(join(dir, f), "utf8"));
  const dump = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const ledger = applied.map((f, i) => `INSERT INTO "d1_migrations" ("id","name") VALUES(${i + 1},'${f}');`);
  const text = (rows) => [...rows.map((t) => `${t.sql};`), ...ledger].join("\n");
  assert.deepEqual(await missingTables(text(dump), dir), []);
  assert.deepEqual(await missingTables(text(dump.filter((t) => t.name !== "orders" && t.name !== "sessions")), dir), ["orders: missing from the export", "sessions: missing from the export"]);
  assert.equal((await missingTables("CREATE TABLE a (x);", dir)).length, 1, "no applied migration listed: not silently fine");
  assert.match((await missingTables("INSERT INTO d1_migrations VALUES(1,'9999_later.sql');", dir))[0], /9999_later\.sql/);
});

test("backup keys and the age used by the backup_missing alert", () => {
  assert.deepEqual(backupKeys("2026-12-09"), { export: "d1/consumer/2026-12-09/export.sql", manifest: "d1/consumer/2026-12-09/manifest.json" });
  assert.throws(() => backupKeys("../x"));
  const now = new Date("2026-12-11T06:00:00Z");
  assert.ok(newestBackupAgeHours(["d1/consumer/2026-12-10/manifest.json", "d1/consumer/2026-12-09/manifest.json"], now) < 26);
  assert.ok(newestBackupAgeHours(["d1/consumer/2026-12-09/manifest.json"], now) > 26);
  assert.equal(newestBackupAgeHours([], now), Infinity);
});

const DOC = readFileSync(join(repo, "docs/release/storage-rules.md"), "utf8");
const day = 86400;
function goodActual(env = "staging", lockDays = 120) {
  return {
    [`generatedart-consumer-backups-${env}`]: { lock: [], lifecycle: [{ id: "b", enabled: true, conditions: { prefix: "d1/consumer/" }, deleteObjectsTransition: { condition: { type: "Age", maxAge: 30 * day } } }] },
    [`generatedart-consumer-${env}`]: { lock: [{ id: "l", enabled: true, prefix: "masters/ordered/", condition: { type: "Age", maxAgeSeconds: lockDays * day } }], lifecycle: [{ id: "d", enabled: true, conditions: { prefix: "masters/draft/" }, deleteObjectsTransition: { condition: { type: "Age", maxAge: 14 * day } } }] },
  };
}

test("storage rules: the intended table parses for staging and production", () => {
  const s = intendedRules(DOC, "staging", { ORDERED_MASTER_LOCK_DAYS: "120" });
  assert.ok(s.some((r) => r.bucket === "generatedart-consumer-staging" && r.prefix === "masters/ordered/" && r.lockDays === 120));
  assert.ok(s.some((r) => r.bucket === "generatedart-consumer-backups-staging" && r.deleteAfterDays === 30));
  assert.ok(intendedRules(DOC, "production", {}).every((r) => !r.bucket.endsWith("-production")));
});

test("storage rules: intended rules pass; lock on draft, missing ordered lock, wrong backup lifecycle and unset lock length fail", () => {
  const intended = intendedRules(DOC, "staging", { ORDERED_MASTER_LOCK_DAYS: "120" });
  assert.deepEqual(compareRules(intended, goodActual()), []);

  const draftLocked = goodActual();
  draftLocked["generatedart-consumer-staging"].lock.push({ id: "x", enabled: true, prefix: "masters/draft/", condition: { type: "Age", maxAgeSeconds: 10 * day } });
  assert.ok(compareRules(intended, draftLocked).some((p) => p.includes("masters/draft/") && p.includes("must have none")));

  const noOrdered = goodActual();
  noOrdered["generatedart-consumer-staging"].lock = [];
  assert.ok(compareRules(intended, noOrdered).some((p) => p.includes("lock of 120 days missing")));

  const wholeBucket = goodActual();
  wholeBucket["generatedart-consumer-staging"].lock = [{ id: "w", enabled: true, prefix: "", condition: { type: "Indefinite" } }];
  assert.ok(compareRules(intended, wholeBucket).some((p) => p.includes("extra lock")));

  const shortBackup = goodActual();
  shortBackup["generatedart-consumer-backups-staging"].lifecycle[0].deleteObjectsTransition.condition.maxAge = 7 * day;
  assert.ok(compareRules(intended, shortBackup).some((p) => p.includes("delete after 30 days")));

  const unset = intendedRules(DOC, "staging", {});
  assert.ok(compareRules(unset, goodActual()).some((p) => p.includes("ORDERED_MASTER_LOCK_DAYS is not set")));
  assert.ok(compareRules(intended, {}).some((p) => p.includes("not found")));
});

const drill = join(here, "..", "scripts", "restore_drill.sh");
test("restore drill refuses every environment but staging, and needs T1", () => {
  for (const env of ["production", "dev", ""]) {
    const r = spawnSync("bash", [drill, "--env", env, "--t1", "2026-12-09T02:00:00Z"], { encoding: "utf8" });
    assert.equal(r.status, 2, env);
    assert.match(r.stderr, /staging only/);
  }
  assert.equal(spawnSync("bash", [drill, "--env", "staging"], { encoding: "utf8" }).status, 2);
});

test("restore drill dry run prints the restore and its undo path and executes nothing", () => {
  const r = spawnSync("bash", [drill, "--env", "staging", "--t1", "2026-12-09T02:00:00Z"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\+ npx wrangler d1 time-travel restore CONSUMER_DB --env staging --timestamp 2026-12-09T02:00:00Z --json/);
  // The replay (step 4): first a dry run that shows the rows are back, then the real one.
  assert.match(r.stdout, /\+ node scripts\/replay_deletion_ledger\.mjs --env staging --after 2026-12-09T02:00:00Z\n\+ node scripts\/replay_deletion_ledger\.mjs --env staging --after 2026-12-09T02:00:00Z --execute\n/);
  assert.match(r.stdout, /dry run: nothing executed/);
});

test("restore drill --execute needs an operator name", () => {
  const r = spawnSync("bash", [drill, "--env", "staging", "--t1", "2026-12-09T02:00:00Z", "--execute"], { encoding: "utf8", env: { ...process.env, DRILL_OPERATOR: "" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /DRILL_OPERATOR/);
});
