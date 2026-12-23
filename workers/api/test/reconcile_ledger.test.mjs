// REL-002 (GeneratedArt/platform#23): ledger reconciliation, the parity
// check, GET /health and the bookmark wrapper's refusals. Local only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { splitStatements, statementTarget, buildReconcileSql } from "../scripts/lib/reconcile.mjs";
import { rehearse } from "../scripts/reconcile_ledger.mjs";
import { compareSnapshots, parity } from "../scripts/verify_schema_parity.mjs";
import { expectedSteps, classifyLedger, snapshotFromRows } from "../scripts/lib/schema_snapshot.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("statement splitter keeps trigger bodies whole and drops comments", () => {
  const sql = `-- c1
CREATE TABLE a (x TEXT DEFAULT 'semi;colon');
CREATE TRIGGER t AFTER INSERT ON a BEGIN
  INSERT INTO b VALUES (new.x);
  UPDATE c SET y = 1;
END;
/* block; comment */ ALTER TABLE a ADD COLUMN z INTEGER;`;
  const s = splitStatements(sql);
  assert.equal(s.length, 3);
  assert.match(s[1], /^CREATE TRIGGER t[\s\S]*END$/);
  assert.deepEqual(statementTarget(s[0]), { kind: "table", table: "a" });
  assert.deepEqual(statementTarget(s[1]), { kind: "trigger", name: "t" });
  assert.deepEqual(statementTarget(s[2]), { kind: "column", table: "a", column: "z" });
  assert.equal(statementTarget("INSERT INTO a VALUES (1)"), null);
});

test("every repository migration splits into recognised statements", async () => {
  const { listMigrationFiles } = await import("../scripts/lib/schema_snapshot.mjs");
  for (const f of listMigrationFiles(join(pkgDir, "migrations"))) {
    const stmts = splitStatements(readFileSync(join(pkgDir, "migrations", f), "utf8"));
    assert.ok(stmts.length > 0, f);
    for (const s of stmts) assert.ok(statementTarget(s) || /^(INSERT|UPDATE|DELETE|REPLACE|DROP|PRAGMA)\b/i.test(s), `${f}: unrecognised ${s.slice(0, 60)}`);
  }
});

test("rehearsal on a disposable synthetic copy: review blocks, skip and apply reach parity", async () => {
  const review = await rehearse({ synthetic: true });
  assert.equal(review.ok, false);
  assert.equal(review.blocked, true);
  assert.ok(review.plan.some((p) => p.migration === "0004_seed_demo_users.sql" && p.action === "needs_review"));

  const skip = await rehearse({ synthetic: true, seedPolicy: "skip" });
  assert.equal(skip.ok, true, JSON.stringify({ ...skip, sql: undefined }));
  assert.deepEqual(skip.pending_after, []);
  assert.deepEqual(skip.schema_diffs, []);
  assert.deepEqual(skip.fk_violations, []);
  assert.deepEqual(skip.count_diffs, []);
  assert.ok(skip.counts_compared >= 9);
  // Only the missing statements of the partly applied 0002 run; license already exists.
  assert.match(skip.sql, /ADD COLUMN engine/);
  assert.doesNotMatch(skip.sql, /ADD COLUMN license/);
  assert.match(skip.sql, /'0003_user_profile_extras\.sql'/);

  const apply = await rehearse({ synthetic: true, seedPolicy: "apply" });
  assert.equal(apply.ok, true);
  assert.ok(apply.expected_count_changes.length > 0);
});

test("type drift is never reconciled automatically", async () => {
  const { steps, final } = await expectedSteps(join(pkgDir, "migrations"));
  const rows = [{ migration: "0002_projects_extras.sql", status: "drift", missing: [], differing: ["projects.license type INTEGER != TEXT"] }];
  const { blocked, plan, sql } = buildReconcileSql(rows, final, join(pkgDir, "migrations"));
  assert.equal(blocked, true);
  assert.equal(plan[0].action, "needs_review");
  assert.doesNotMatch(sql, /INSERT OR IGNORE INTO d1_migrations/);
  assert.ok(steps.length > 0);
});

// The production database as observed on 2026-12-23: another migration
// lineage that happens to share the name 0001_init.sql. Names and types only.
test("a database from another migration lineage is refused, not reconciled", async () => {
  const file = join(pkgDir, "..", "..", "docs", "release", "observations", "2026-12-23.json");
  const { observations } = JSON.parse(readFileSync(file, "utf8"));
  const get = (id) => observations.find((o) => o.id === id).result;
  const { tables, indexes } = get("d1_schema");
  const master = [
    ...Object.keys(tables).map((name) => ({ type: "table", name })),
    ...indexes.map((name) => ({ type: "index", name })),
  ];
  const columns = Object.entries(tables).flatMap(([tbl, cols]) => cols.map((c) => ({ tbl, name: c.split(":")[0], type: c.split(":")[1] })));
  const observed = snapshotFromRows(master, columns);
  const dir = join(pkgDir, "migrations");
  const { steps, final } = await expectedSteps(dir);
  const rows = classifyLedger(steps, get("d1_ledger"), observed, final);
  assert.equal(rows[0].status, "drift", "0001 is in the ledger, but its tables are not this repository's");
  const { blocked, plan } = buildReconcileSql(rows, observed, dir, { seedPolicy: "skip" });
  assert.equal(blocked, true);
  assert.match(plan[0].reason, /users\.id type TEXT != INTEGER/);
});

test("parity: fresh apply equals itself; a missing column is reported", async () => {
  const { final } = await expectedSteps(join(pkgDir, "migrations"));
  assert.deepEqual(compareSnapshots(final, final), []);
  const broken = structuredClone(final);
  delete broken.tables.projects.columns.engine;
  assert.deepEqual(compareSnapshots(final, broken), ["column projects.engine missing"]);

  const dir = mkdtempSync(join(tmpdir(), "ga-parity-"));
  const file = join(dir, "db.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  for (const f of (await import("../scripts/lib/schema_snapshot.mjs")).listMigrationFiles(join(pkgDir, "migrations"))) db.exec(readFileSync(join(pkgDir, "migrations", f), "utf8"));
  db.close();
  const r = await parity({ expected: "fresh:migrations", actual: `sqlite:${file}`, baseline: null });
  assert.equal(r.ok, true, JSON.stringify(r.schema_diffs));
  const r2 = await parity({ actual: `sqlite:${file}`, baseline: { users: 999 } });
  assert.equal(r2.ok, false);
  assert.match(r2.count_diffs[0], /^users: 999 -> \d+$/);
});

test("GET /health reports env and consumer binding presence only", async () => {
  const cache = join(pkgDir, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const out = join(mkdtempSync(join(cache, "ga-health-")), "health.mjs");
  await build({ entryPoints: [join(pkgDir, "src", "lib", "health.ts")], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "silent" });
  const { healthBody } = await import(pathToFileURL(out).href);
  const bare = healthBody({}, 1);
  assert.deepEqual(bare, { ok: true, service: "generatedart-api", ts: 1, env: "dev", consumer: { db: false, bucket: false } });
  const staging = healthBody({ ENVIRONMENT: "staging", CONSUMER_DB: { prepare() {} }, CONSUMER_BUCKET: { get() {} } }, 2);
  assert.deepEqual(staging.consumer, { db: true, bucket: true });
  assert.equal(staging.env, "staging");
  assert.equal(healthBody({ ENVIRONMENT: "something-else" }, 3).env, "dev");
  // No id or name of any binding is serialised.
  assert.doesNotMatch(JSON.stringify(staging), /generatedart-consumer|database_id/);
});

function stubWrangler(dir, { pending = "0002_identity.sql", bookmark = "00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683" } = {}) {
  const calls = join(dir, "calls.log");
  const bin = join(dir, "wrangler");
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(calls)}
case "$*" in
  "d1 migrations list"*) echo "| ${pending} |" ;;
  "d1 time-travel info"*) echo '{"bookmark":"${bookmark}"}' ;;
  "d1 migrations apply"*) echo applied ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  return { bin, calls };
}

test("bookmark wrapper refuses bad input and unapproved production applies", () => {
  const run = (args, env = {}) => spawnSync("bash", [join(pkgDir, "scripts", "migrate_with_bookmark.sh"), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(run(["NOPE", "staging"]).status, 2);
  assert.equal(run(["DB", "local"]).status, 2);
  const prod = run(["DB", "production"]);
  assert.equal(prod.status, 2);
  assert.match(prod.stderr, /needs --yes/);
  const noOwner = run(["DB", "production", "--yes"], { MIGRATE_APPROVED_BY: "" });
  assert.match(noOwner.stderr, /MIGRATE_APPROVED_BY/);
  // Staging ids are still placeholders: the wrapper refuses before touching wrangler.
  const dir = mkdtempSync(join(tmpdir(), "ga-wrap-"));
  const { bin, calls } = stubWrangler(dir);
  const stg = run(["CONSUMER_DB", "staging"], { WRANGLER: bin });
  assert.equal(stg.status, 2);
  assert.match(stg.stderr, /could not resolve/);
  assert.equal(existsSync(calls), false);
});

test("bookmark wrapper logs the bookmark before it applies (production config, stubbed wrangler)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ga-wrap-"));
  const { bin, calls } = stubWrangler(dir, { pending: "0022_example.sql" });
  const log = join(dir, "migration-log.md");
  const r = spawnSync("bash", [join(pkgDir, "scripts", "migrate_with_bookmark.sh"), "DB", "production", "--yes"], {
    encoding: "utf8",
    env: { ...process.env, WRANGLER: bin, MIGRATION_LOG: log, MIGRATE_APPROVED_BY: "owner-test" },
  });
  assert.equal(r.status, 0, r.stderr);
  const lines = readFileSync(calls, "utf8").trim().split("\n");
  assert.match(lines[0], /^d1 migrations list DB --env production --remote/);
  assert.match(lines[1], /^d1 time-travel info generatedart --env production --json/);
  assert.match(lines[2], /^d1 migrations apply DB --env production --remote/);
  const logText = readFileSync(log, "utf8");
  assert.match(logText, /\| production \| generatedart \(DB\) \| 0022_example\.sql \| `00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683` \| owner-test \|/);
});

test("bookmark wrapper refuses to apply without a bookmark", () => {
  const dir = mkdtempSync(join(tmpdir(), "ga-wrap-"));
  const { bin, calls } = stubWrangler(dir, { bookmark: "" });
  const r = spawnSync("bash", [join(pkgDir, "scripts", "migrate_with_bookmark.sh"), "DB", "production", "--yes"], {
    encoding: "utf8",
    env: { ...process.env, WRANGLER: bin, MIGRATION_LOG: join(dir, "log.md"), MIGRATE_APPROVED_BY: "owner-test" },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refusing to apply without one/);
  assert.ok(!readFileSync(calls, "utf8").includes("migrations apply"));
});
