// The G7 drill (#81): scripts/alert_drill.mjs against the real schema and rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { commerceDb } from "./fixtures/commerce/builders.mjs";
import { DRILLED, parseArgs, plantSql, removeSql, settleSql } from "../scripts/alert_drill.mjs";

const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const DRILL = "drill_0123456789ab";
const TABLES = ["accounts", "quotes", "orders", "production_jobs", "job_fulfilment", "disputes"];
const exec = (db, list) => { for (const s of list) db.raw.exec(s); };

test("the planted rows fire every drilled rule; cleanup clears them all and leaves no row", async () => {
  const db = commerceDb({ withProofs: false });
  const env = makeEnv({ CONSUMER_DB: db, ALERT_MOCK: "1" });
  const now = Math.floor(Date.now() / 1000);
  const evaluate = (at) => captureLogs(() => R.evaluateAlerts(env, at)).then((r) => r.result);
  const rows = () => TABLES.map((t) => db.q(`SELECT COUNT(*) n FROM ${t}`)[0].n);
  const before = rows();
  const edges = db.q("SELECT from_status, to_status FROM order_transitions");
  exec(db, plantSql(DRILL, now, edges));
  db.raw.prepare("INSERT INTO ops_counters (kind, bucket_min, count) VALUES ('webhook_sig_fail', ?, 3)").run(Math.floor(now / 60)); // the three posts
  assert.deepEqual((await evaluate(now)).fired.sort(), [...DRILLED].sort());

  exec(db, settleSql(DRILL, now, edges, db.q("SELECT id, status FROM orders WHERE account_id = ?", DRILL), null));
  exec(db, removeSql(DRILL));
  assert.deepEqual(rows(), before);
  assert.deepEqual((await evaluate(now + 660)).resolved.sort(), [...DRILLED].sort());
});

test("cleanup touches no other row and puts the real heartbeat back", () => {
  const db = commerceDb({ withProofs: false });
  const now = Math.floor(Date.now() / 1000);
  const edges = db.q("SELECT from_status, to_status FROM order_transitions");
  const other = "drill_ba9876543210";
  db.raw.prepare("INSERT INTO ops_heartbeats (name, last_ok_at) VALUES ('ledger_match', ?)").run(now - 100);
  exec(db, plantSql(other, now, edges));
  const kept = JSON.stringify(db.q("SELECT id, status FROM orders ORDER BY id"));
  exec(db, plantSql(DRILL, now, edges));
  exec(db, settleSql(DRILL, now, edges, db.q("SELECT id, status FROM orders WHERE account_id = ?", DRILL), now - 100));
  exec(db, removeSql(DRILL));
  assert.equal(JSON.stringify(db.q("SELECT id, status FROM orders ORDER BY id")), kept);
  assert.equal(db.q("SELECT COUNT(*) n FROM disputes WHERE closed_at IS NULL")[0].n, 1);
  assert.equal(db.q("SELECT last_ok_at FROM ops_heartbeats WHERE name = 'ledger_match'")[0].last_ok_at, now - 100);
});

test("it refuses production, a missing environment, a remote address for a local run, and staging without its ids", () => {
  for (const env of [["--env", "production"], [], ["--env", "local"], ["--env", "local", "--persist-to", "x", "--api", "https://api.generatedart.com"], ["--env", "staging", "--api", "http://127.0.0.1:1"], ["--env", "staging", "--cleanup", "x' OR 1"]])
    assert.throws(() => parseArgs(env), /./, env.join(" "));
  const script = new URL("../scripts/alert_drill.mjs", import.meta.url).pathname;
  const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  const prod = run(["--env", "production", "--execute"]);
  assert.equal(prod.status, 2);
  assert.match(prod.stderr, /refuses --env 'production'/);
  assert.match(run(["--env", "staging", "--execute"]).stderr, /DRILL_OPERATOR/);
  const dry = run(["--env", "staging"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /nothing is sent or written/);
});
