// REL-002 (GeneratedArt/platform#23): environment rules for wrangler.toml.
// Reads the config through wrangler's own reader so the test sees exactly
// what `wrangler deploy --env <x>` would. No network, no credentials.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { unstable_readConfig } from "wrangler";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cfgPath = join(pkgDir, "wrangler.toml");
const read = (env) => unstable_readConfig({ config: cfgPath, env }, { hideWarnings: true });
const MOCKS = ["RENDER_MOCK", "TRAINING_MOCK", "AI_MOCK", "GITHUB_MOCK", "PINNING_MOCK"];

const envs = { local: read(undefined), staging: read("staging"), production: read("production") };

test("staging declares every binding the release needs", () => {
  const s = envs.staging;
  assert.equal(s.name, "generatedart-api-staging");
  const d1 = s.d1_databases.map((d) => d.binding).sort();
  const kv = s.kv_namespaces.map((k) => k.binding).sort();
  const r2 = s.r2_buckets.map((b) => b.binding).sort();
  assert.deepEqual(d1, ["CONSUMER_DB", "DB"]);
  assert.deepEqual(kv, ["RATE_LIMIT", "SESSIONS"]);
  assert.deepEqual(r2, ["CAPTURES", "CONSUMER_BACKUPS", "CONSUMER_BUCKET"]);
  assert.equal(s.vars.ENVIRONMENT, "staging");
  assert.ok(s.vars.COOKIE_DOMAIN && s.vars.ALLOWED_ORIGINS);
  assert.deepEqual(s.triggers.crons.map((c) => (typeof c === "string" ? c : c.cron)).sort(), ["* * * * *", "*/5 * * * *", "0 4 * * *"]);
  // Staging alerts never reach production channels.
  assert.ok(!s.vars.UPTIME_PUBLIC_BASE && !s.vars.UPTIME_PROJECT_PROBE_URL);
});

test("print masters (REL-307 #53): staging binds Browser Run and opens its own site; production does not", () => {
  const s = envs.staging;
  assert.equal(s.browser?.binding, "BROWSER");
  assert.ok(s.vars.ALLOWED_ORIGINS.split(",").includes(s.vars.SITE_ORIGIN), "the page opened is the staging site");
  assert.ok(!("MASTER_RENDER_MOCK" in s.vars), "the mock would replace the real renderer");
  assert.ok(!envs.production.browser, "production waits for decision D10");
});

test("backup (REL-605 #80): staging binds an EU CONSUMER_BACKUPS bucket and the BackupWorkflow; production not before a green drill", () => {
  const s = envs.staging;
  const b = s.r2_buckets.find((x) => x.binding === "CONSUMER_BACKUPS");
  assert.equal(b.jurisdiction, "eu");
  assert.notEqual(b.bucket_name, s.r2_buckets.find((x) => x.binding === "CONSUMER_BUCKET").bucket_name, "backups live in a separate bucket");
  assert.deepEqual(s.workflows.map((w) => [w.binding, w.class_name]).sort(), [["BACKUP_WORKFLOW", "BackupWorkflow"], ["ORDER_WORKFLOW", "OrderWorkflow"]]);
  assert.ok(!s.vars.BACKUP_ENABLED, "backup is switched on by OPS, not by this config");
  assert.ok(!envs.production.r2_buckets.some((x) => x.binding === "CONSUMER_BACKUPS"));
  assert.ok(!(envs.production.workflows ?? []).length);
});

test("every environment that binds CONSUMER_BUCKET declares jurisdiction eu", () => {
  for (const [name, c] of Object.entries(envs)) {
    for (const b of c.r2_buckets.filter((b) => b.binding === "CONSUMER_BUCKET")) assert.equal(b.jurisdiction, "eu", name);
  }
  assert.ok(envs.staging.r2_buckets.some((b) => b.binding === "CONSUMER_BUCKET"));
});

test("CONSUMER_DB always uses migrations-consumer", () => {
  for (const [name, c] of Object.entries(envs)) {
    for (const d of c.d1_databases.filter((d) => d.binding === "CONSUMER_DB")) assert.equal(d.migrations_dir, "migrations-consumer", name);
  }
});

test("staging and production share no database id, namespace id or bucket name", () => {
  const ids = (c) => new Set([...c.d1_databases.map((d) => `d1:${d.database_id}`), ...c.d1_databases.map((d) => `d1n:${d.database_name}`), ...c.kv_namespaces.map((k) => `kv:${k.id}`), ...c.r2_buckets.map((b) => `r2:${b.bucket_name}`)]);
  const s = ids(envs.staging);
  for (const x of ids(envs.production)) assert.ok(!s.has(x), `shared resource ${x}`);
});

test("production carries no mock flag and reports its environment", () => {
  const p = envs.production;
  for (const m of MOCKS) assert.ok(!(m in p.vars), `${m} in env.production.vars`);
  assert.equal(p.vars.ENVIRONMENT, "production");
  // Production origins stay production; no staging host leaks in.
  assert.ok(!/staging/.test(p.vars.ALLOWED_ORIGINS));
  assert.ok(!/staging/.test(JSON.stringify(p.routes)));
});

test("the 60-day reprint window (owner, #77) is set everywhere; the jobs that use it stay off", () => {
  for (const [name, c] of Object.entries(envs)) {
    assert.equal(c.vars.REPRINT_WINDOW_DAYS, "60", name);
    for (const v of ["RETENTION_ENABLED", "ACCOUNT_DELETE_ENABLED"]) assert.ok(!(v in c.vars), `${v} in ${name}`);
  }
});

test("staging origins and cookie domain stay on staging hosts", () => {
  const v = envs.staging.vars;
  for (const o of v.ALLOWED_ORIGINS.split(",")) assert.match(o.trim(), /^https:\/\/([a-z0-9-]+\.)*staging\.generatedart\.com$/);
  assert.match(v.COOKIE_DOMAIN, /staging\.generatedart\.com$/);
  const patterns = (envs.staging.routes || []).map((r) => (typeof r === "string" ? r : r.pattern));
  assert.ok(patterns.includes("api.staging.generatedart.com/*"), JSON.stringify(patterns));
});

test("migrations-consumer: every NNNN_*.sql has a down/ twin", () => {
  const dir = join(pkgDir, "migrations-consumer");
  const ups = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f));
  assert.ok(ups.includes("0001_meta.sql"));
  for (const f of ups) assert.ok(existsSync(join(dir, "down", f.replace(/\.sql$/, ".down.sql"))), `missing down/${f.replace(/\.sql$/, ".down.sql")}`);
});

test("consumer 0001_meta: up, down, up leaves the same schema as one up", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const up = readFileSync(join(pkgDir, "migrations-consumer", "0001_meta.sql"), "utf8");
  const down = readFileSync(join(pkgDir, "migrations-consumer", "down", "0001_meta.down.sql"), "utf8");
  const schema = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
  const once = new DatabaseSync(":memory:");
  once.exec(up);
  const cycled = new DatabaseSync(":memory:");
  cycled.exec(up);
  cycled.exec(down);
  assert.deepEqual(schema(cycled), []);
  cycled.exec(up);
  assert.deepEqual(schema(cycled), schema(once));
  const meta = Object.fromEntries(cycled.prepare("SELECT key, value FROM schema_meta").all().map((r) => [r.key, r.value]));
  assert.deepEqual(meta, { jurisdiction: "eu", schema_owner: "consumer" });
});
