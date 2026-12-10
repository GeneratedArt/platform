// REL-309 (#77), retention schedule gap from #246: the daily job sweeps
// expired passkey and wallet challenges (auth_challenges) without waiting
// for the next challenge to be issued. Pending challenges are kept.
// Synthetic rows; pending challenges come from the real route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { caller, loadModule } from "./helpers/app.mjs";
import { captureLogs, makeEnv, now } from "./helpers/env.mjs";

const worker = (await loadModule("src/index.ts", "retention-challenges-worker")).default;
const R = await loadModule("src/jobs/retention.ts", "retention-challenges");
const ON = { RETENTION_ENABLED: "1", PASSKEYS_ENABLED: "1", WEBAUTHN_RP_ID: "generatedart.com", WEBAUTHN_ORIGINS: "https://generatedart.com" };
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const count = (db, where = "1", ...b) => db.q(`SELECT COUNT(*) n FROM auth_challenges WHERE ${where}`, ...b)[0].n;
const KINDS = ["passkey_register", "passkey_login", "wallet_link"];

function insertExpired(db, n, at) {
  const st = db.raw.prepare("INSERT INTO auth_challenges (id_hash, kind, session_id_hash, user_handle, expires_at) VALUES (?, ?, NULL, NULL, ?)");
  for (let i = 0; i < n; i++) st.run(randomBytes(16).toString("hex"), KINDS[i % 3], at - (i % 7));
}

test("auth_challenges: expired rows of every kind go, pending ones stay usable; the boundary matches the consume check; dry run and replay change nothing", async () => {
  const env = makeEnv(ON);
  const db = env.CONSUMER_DB;
  const call = caller(worker, env);
  // Two pending login challenges issued by the real route (issuing also sweeps, so they come first).
  for (let i = 0; i < 2; i++) {
    const r = await quiet(() => call("POST", "/v1/auth/passkey/login/options", { body: {} }));
    assert.equal(r.status, 200, r.text);
  }
  const pending = db.q("SELECT id_hash, expires_at FROM auth_challenges");
  assert.equal(pending.length, 2);
  const t = now();
  assert.ok(pending.every((p) => p.expires_at > t));
  // No traffic since: expired rows of every kind, and one expiring exactly now.
  insertExpired(db, 9, t - 60);
  db.raw.prepare("INSERT INTO auth_challenges (id_hash, kind, expires_at) VALUES ('edge', 'wallet_link', ?)").run(t);
  assert.equal(count(db), 12);

  env.RETENTION_DRY_RUN = "1";
  const dry = await quiet(() => R.runRetention(env, t));
  assert.equal(dry.counts.auth_challenges, 10);
  assert.equal(count(db), 12, "dry run deletes nothing");
  delete env.RETENTION_DRY_RUN;

  const run = await quiet(() => R.runRetention(env, t));
  assert.equal(run.counts.auth_challenges, 10);
  // expires_at <= now is exactly what the consuming DELETE refuses (expires_at > now).
  assert.deepEqual(db.q("SELECT id_hash FROM auth_challenges ORDER BY id_hash").map((r) => r.id_hash), pending.map((p) => p.id_hash).sort());
  const consumed = db.q("DELETE FROM auth_challenges WHERE id_hash = ? AND kind = 'passkey_login' AND expires_at > ? RETURNING id_hash", pending[0].id_hash, t);
  assert.equal(consumed.length, 1, "a kept challenge is still consumable once");

  const again = await quiet(() => R.runRetention(env, t));
  assert.equal(again.counts.auth_challenges, 0);
  assert.equal(count(db), 1);
  // Later, the pending one expires too.
  await quiet(() => R.runRetention(env, pending[1].expires_at));
  assert.equal(count(db), 0);
  const detail = db.q("SELECT detail_json FROM retention_runs ORDER BY rowid DESC LIMIT 1")[0].detail_json;
  assert.doesNotMatch(detail, /[0-9a-f]{32}/, "counts only, no challenge ids");
});

test("auth_challenges: bounded batches; at most CHALLENGE_BATCH × CHALLENGE_MAX_BATCHES per run, the rest the next day; pending rows untouched throughout", async () => {
  const env = makeEnv(ON);
  const db = env.CONSUMER_DB;
  const t = now();
  const cap = R.CHALLENGE_BATCH * R.CHALLENGE_MAX_BATCHES;
  const extra = 7;
  insertExpired(db, cap + extra, t - 600);
  db.raw.prepare("INSERT INTO auth_challenges (id_hash, kind, expires_at) VALUES ('keep', 'passkey_register', ?)").run(t + 300);
  const first = await quiet(() => R.runRetention(env, t));
  assert.equal(first.counts.auth_challenges, cap);
  assert.equal(count(db, "expires_at <= ?", t), extra);
  const second = await quiet(() => R.runRetention(env, t + 60));
  assert.equal(second.counts.auth_challenges, extra);
  assert.equal(count(db, "expires_at <= ?", t + 60), 0);
  assert.deepEqual(db.q("SELECT id_hash FROM auth_challenges").map((r) => r.id_hash), ["keep"]);
});

test("auth_challenges: off with the rest of retention when RETENTION_ENABLED is unset", async () => {
  const env = makeEnv({ ...ON, RETENTION_ENABLED: undefined });
  insertExpired(env.CONSUMER_DB, 3, now() - 60);
  assert.equal(await R.runRetention(env), null);
  assert.equal(count(env.CONSUMER_DB), 3);
});

test("auth_challenges: a failure mid-sweep is contained: the later rules still run, the run records one error with no challenge data, and the next run finishes the rest", async () => {
  const env = makeEnv(ON);
  const db = env.CONSUMER_DB;
  const t = now();
  const total = R.CHALLENGE_BATCH + 11;
  insertExpired(db, total, t - 600);
  db.raw.prepare("INSERT INTO auth_challenges (id_hash, kind, expires_at) VALUES ('held_ch', 'passkey_login', ?)").run(t + 300);
  // The second DELETE batch fails once (a D1 error after the first batch committed).
  const realPrepare = db.prepare.bind(db);
  const ran = [];
  let deletes = 0;
  db.prepare = (sql) => {
    ran.push(sql);
    if (sql.startsWith("DELETE FROM auth_challenges") && ++deletes === 2) throw new Error("D1_ERROR: synthetic");
    return realPrepare(sql);
  };
  const { result: run1, lines } = await captureLogs(() => R.runRetention(env, t));
  db.prepare = realPrepare;
  assert.equal(run1.errors, 1);
  assert.equal(run1.counts.auth_challenges, -1);
  const failAt = ran.findIndex((s) => s.startsWith("DELETE FROM auth_challenges"));
  for (const later of ["FROM order_lookups", "FROM drafts"]) {
    assert.ok(ran.findIndex((s) => s.includes(later)) > failAt, `${later} still ran after the failure`);
  }
  assert.equal(count(db, "expires_at <= ?", t), total - R.CHALLENGE_BATCH, "the committed batch stays done");
  assert.equal(count(db, "id_hash = 'held_ch'"), 1);
  const failed = lines.filter((l) => l.includes("retention_rule_failed"));
  assert.equal(failed.length, 1);
  assert.match(failed[0], /"rule":"auth_challenges"/);
  const row = db.q("SELECT errors, detail_json FROM retention_runs ORDER BY rowid DESC LIMIT 1")[0];
  assert.equal(row.errors, 1);
  for (const text of [row.detail_json, lines.join("\n")]) {
    assert.doesNotMatch(text, /[0-9a-f]{32}|synthetic|held_ch/, "counts only: no challenge ids, no error text");
  }

  const run2 = await quiet(() => R.runRetention(env, t + 60));
  assert.equal(run2.errors, 0);
  assert.equal(run2.counts.auth_challenges, total - R.CHALLENGE_BATCH);
  assert.deepEqual(db.q("SELECT id_hash FROM auth_challenges").map((r) => r.id_hash), ["held_ch"]);
  const run3 = await quiet(() => R.runRetention(env, t + 120));
  assert.equal(run3.counts.auth_challenges, 0, "nothing left: a no-match run changes nothing");
});
