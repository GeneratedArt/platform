// Nightly consumer D1 export Workflow (REL-605 #80 part 2), against a fake
// D1 export API and an in-memory R2 bucket. No Cloudflare account is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { buildManifest as nodeManifest } from "../scripts/lib/backup.mjs";

const B = await loadModule("src/backup/run.ts", "backupRun");
const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const W = await loadModule("src/workflows/backup.ts", "backupWorkflow");

const EMAIL = "zz-backup-sentinel@example.invalid";
const DUMP = [
  "PRAGMA defer_foreign_keys=TRUE;",
  "CREATE TABLE accounts (id TEXT PRIMARY KEY, kind TEXT);",
  "INSERT INTO accounts VALUES('a1','member');",
  "INSERT INTO accounts VALUES('a2','guest');",
  'CREATE TABLE "identities" (subject TEXT);',
  `INSERT INTO "identities" VALUES('${EMAIL}');`,
  "CREATE TABLE d1_migrations (id INTEGER);",
  "INSERT INTO d1_migrations VALUES(1);",
  "",
].join("\n");
const SIGNED = "https://d1-exports.example.invalid/dump.sql?X-Signature=zz-signed-secret";
const T0 = Date.parse("2026-12-09T04:00:00Z");

class R2Shim {
  constructor() {
    this.objects = new Map();
  }
  async put(key, value, opts = {}) {
    const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
    this.objects.set(key, { bytes, opts });
    return { key };
  }
}

function fakeExportApi({ activePolls = 2, failWith = null, dumpStatus = 200 } = {}) {
  const calls = [];
  let polls = 0;
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null });
    if (String(url) === SIGNED) return new Response(DUMP, { status: dumpStatus, headers: { "content-length": String(Buffer.byteLength(DUMP)) } });
    const body = JSON.parse(init.body);
    if (!body.current_bookmark) return Response.json({ success: true, result: { at_bookmark: "bm-0001", status: "active" } });
    if (failWith) return Response.json({ success: true, result: { status: "error", error: failWith } });
    polls += 1;
    if (polls <= activePolls) return Response.json({ success: true, result: { at_bookmark: "bm-0001", status: "active" } });
    return Response.json({ success: true, result: { at_bookmark: "bm-0001", status: "complete", result: { filename: "dump.sql", signed_url: SIGNED } } });
  };
  f.calls = calls;
  return f;
}

function fakeStep() {
  const outputs = [];
  const sleeps = [];
  return {
    outputs,
    sleeps,
    async do(name, fn) {
      const out = await fn();
      outputs.push({ name, out });
      return out;
    },
    async sleep(name, s) {
      sleeps.push([name, s]);
    },
  };
}

function enabledEnv(extra = {}) {
  return makeEnv({
    ENVIRONMENT: "staging",
    BACKUP_ENABLED: "1",
    BACKUP_D1_DATABASE_ID: "db-uuid-staging",
    CF_ACCOUNT_ID: "acct-123",
    CF_API_TOKEN_D1_EXPORT: "tok-zz-d1-export",
    CONSUMER_BACKUPS: new R2Shim(),
    ...extra,
  });
}

test("off unless BACKUP_ENABLED=1: no call is made", async () => {
  const f = fakeExportApi();
  const r = await B.runBackup(makeEnv(), { fetch: f, step: fakeStep(), now: () => T0 });
  assert.deepEqual(r, { status: "disabled" });
  assert.equal(f.calls.length, 0);
});

test("enabled but unconfigured: fails naming what is missing, never a value", async () => {
  const env = enabledEnv({ CF_API_TOKEN_D1_EXPORT: undefined, CONSUMER_BACKUPS: undefined });
  await assert.rejects(B.runBackup(env, { fetch: fakeExportApi(), step: fakeStep(), now: () => T0 }), (e) => {
    assert.equal(e.message, "backup_unconfigured:CONSUMER_BACKUPS,CF_API_TOKEN_D1_EXPORT");
    return true;
  });
});

test("exports, polls, stores export.sql and manifest.json under d1/consumer/{date}/, and beats", async () => {
  const env = enabledEnv();
  const f = fakeExportApi({ activePolls: 2 });
  const step = fakeStep();
  let t = T0;
  const { result: r, lines } = await captureLogs(() => B.runBackup(env, { fetch: f, step, now: () => (t += 1000) }));
  assert.equal(r.status, "stored");
  assert.equal(r.key, "d1/consumer/2026-12-09");

  const api = f.calls.filter((c) => c.url !== SIGNED);
  assert.ok(api.every((c) => c.url === "https://api.cloudflare.com/client/v4/accounts/acct-123/d1/database/db-uuid-staging/export" && c.method === "POST"));
  assert.ok(api.every((c) => c.auth === "Bearer tok-zz-d1-export" && c.body.output_format === "polling"));
  assert.deepEqual(step.sleeps.map(([, s]) => s), [B.POLL_SECONDS, B.POLL_SECONDS]);

  const objs = env.CONSUMER_BACKUPS.objects;
  assert.deepEqual([...objs.keys()].sort(), ["d1/consumer/2026-12-09/export.sql", "d1/consumer/2026-12-09/manifest.json"]);
  const sql = objs.get("d1/consumer/2026-12-09/export.sql");
  assert.equal(sql.bytes.toString(), DUMP);
  const m = JSON.parse(objs.get("d1/consumer/2026-12-09/manifest.json").bytes.toString());
  assert.equal(m.sha256, createHash("sha256").update(DUMP).digest("hex"));
  assert.equal(sql.opts.sha256, m.sha256);
  assert.deepEqual(m.table_row_counts, { accounts: 2, identities: 1 });
  assert.equal(m.environment, "staging");

  // Parity with the operator-side manifest (scripts/lib/backup.mjs).
  const n = nodeManifest(DUMP, { started_at: m.started_at, finished_at: m.finished_at, database: "consumer", environment: "staging" });
  assert.deepEqual(m, n);

  // Step outputs are persisted by Workflows: no signed URL, token or row in them, nor in logs.
  const persisted = JSON.stringify(step.outputs);
  for (const needle of ["zz-signed-secret", "tok-zz-d1-export", EMAIL]) {
    assert.ok(!persisted.includes(needle), `step output carries ${needle}`);
    assert.ok(!lines.join("\n").includes(needle), `log carries ${needle}`);
  }
  assert.equal(env.CONSUMER_DB.q("SELECT name FROM ops_heartbeats")[0].name, "backup");
  assert.ok(lines.some((l) => l.includes('"msg":"backup"') && l.includes('"ok":true')));
});

test("an export that never completes fails after MAX_POLLS; an export error fails at once", async () => {
  const step = fakeStep();
  await assert.rejects(B.runBackup(enabledEnv(), { fetch: fakeExportApi({ activePolls: 1e9 }), step, now: () => T0 }), /d1_export_timeout/);
  assert.equal(step.sleeps.length, B.MAX_POLLS);
  await assert.rejects(B.runBackup(enabledEnv(), { fetch: fakeExportApi({ failWith: "boom" }), step: fakeStep(), now: () => T0 }), /d1_export_failed/);
  await assert.rejects(B.runBackup(enabledEnv(), { fetch: fakeExportApi({ activePolls: 0, dumpStatus: 403 }), step: fakeStep(), now: () => T0 }), /d1_dump_http_403/);
});

test("the Workflow class delegates to runBackup and returns a summary only", async () => {
  const env = makeEnv();
  const wf = new W.BackupWorkflow({}, env);
  const out = await wf.run({ payload: {} }, { do: (n, fn) => fn(), sleep: async () => {} });
  assert.deepEqual(out, { status: "disabled" });
});

test("daily cron starter: disabled, unbound, started once per date, duplicate is a no-op", async () => {
  assert.equal(await B.startBackup(makeEnv(), T0), "disabled");
  const { result } = await captureLogs(() => B.startBackup(makeEnv({ BACKUP_ENABLED: "1" }), T0));
  assert.equal(result, "unbound");
  const created = new Set();
  const BACKUP_WORKFLOW = {
    async create({ id }) {
      if (created.has(id)) throw new Error(`instance ${id} already exists`);
      created.add(id);
      return { id };
    },
  };
  const env = makeEnv({ BACKUP_ENABLED: "1", BACKUP_WORKFLOW });
  assert.equal(await B.startBackup(env, T0), "started");
  assert.equal(await B.startBackup(env, T0 + 3600_000), "exists");
  assert.deepEqual([...created], ["backup-2026-12-09"]);
});

test("backup_missing (B1): unavailable while backup is off; fires with no or stale heartbeat; clear when fresh", async () => {
  const now = Math.floor(T0 / 1000);
  let res = await captureLogs(() => R.evaluateAlerts(makeEnv({ ALERT_MOCK: "1" }), now));
  assert.ok(res.result.unavailable.includes("backup_missing"));

  const env = makeEnv({ ALERT_MOCK: "1", BACKUP_ENABLED: "1" });
  res = await captureLogs(() => R.evaluateAlerts(env, now));
  assert.ok(res.result.fired.includes("backup_missing"), "never ran: fires");

  const env2 = makeEnv({ ALERT_MOCK: "1", BACKUP_ENABLED: "1" });
  env2.CONSUMER_DB.raw.prepare("INSERT INTO ops_heartbeats (name, last_ok_at) VALUES ('backup', ?)").run(now - 3600);
  res = await captureLogs(() => R.evaluateAlerts(env2, now));
  assert.ok(!res.result.firing.includes("backup_missing"));
  env2.CONSUMER_DB.raw.prepare("UPDATE ops_heartbeats SET last_ok_at = ? WHERE name = 'backup'").run(now - 27 * 3600);
  res = await captureLogs(() => R.evaluateAlerts(env2, now + 1));
  assert.ok(res.result.fired.includes("backup_missing"));
});
