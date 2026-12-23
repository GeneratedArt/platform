// REL-309 (#77) and REL-310 (#94) over real REL-305 pieces (S05, consumer
// migrations 0008-0009): the "pieces" deletion participant and export
// section from src/account/pieceParticipant.ts, through the real router.
// Pieces are kept with POST /v1/pieces; every input is synthetic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const worker = await loadWorker();
const P = await loadModule("src/account/pieceParticipant.ts", "piece-participant");
const KEY = randomBytes(32).toString("base64");
const q16 = (r) => r.points.map((p) => Math.round(p * 65535));
const now = () => Math.floor(Date.now() / 1000);

function pEnv(o = {}) {
  return makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: KEY, SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
    ACCOUNT_DELETE_ENABLED: "1", ...o,
  });
}
async function giveAll(call, cookie) {
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(r.status === 201 || r.status === 200, `consent ${purpose}: ${r.status}`);
  }
}
async function member(env, call) {
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(env.CONSUMER_DB, acct);
  await giveAll(call, s.cookie);
  return { acct, ...s };
}
function body(seed) {
  return {
    schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
    recipe: { points_q16: q16(syntheticRecipe(seed)) },
    provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
    preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
  };
}
async function keep(call, cookie, seed) {
  const r = await call("POST", "/v1/pieces", { cookie, body: body(seed), headers: { "Idempotency-Key": randomUUID() } });
  assert.equal(r.status, 201, r.text);
  return r.json.piece.id;
}
const count = (env, sql, ...b) => env.CONSUMER_DB.raw.prepare(sql).get(...b).n;

test("DELETE /v1/account with two kept pieces: rows, recipes, previews and draft masters gone; ledger names each; account removed", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await member(env, call);
  const ids = [await keep(call, m.cookie, 1), await keep(call, m.cookie, 2)];
  // A draft master object under the reserved prefix (REL-307).
  await env.CONSUMER_BUCKET.put(`masters/draft/${ids[0]}/mst_x.png`, new Uint8Array([1, 2, 3]));
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.acct);

  const r = await call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } });
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "completed");
  for (const t of ["pieces", "piece_inputs"]) assert.equal(count(env, `SELECT COUNT(*) n FROM ${t} WHERE ${t === "pieces" ? "id" : "piece_id"} IN (?, ?)`, ...ids), 0, t);
  assert.equal(count(env, "SELECT COUNT(*) n FROM accounts WHERE id = ?", m.acct), 0);
  for (const id of ids) for (const prefix of [`recipes/${id}`, `previews/${id}`, `masters/draft/${id}/`]) assert.deepEqual(env.CONSUMER_BUCKET.keys(prefix), [], prefix);
  const ledger = env.CONSUMER_DB.raw.prepare("SELECT subject_kind || ':' || subject_id AS s FROM deletion_ledger").all().map((x) => x.s);
  for (const id of ids) for (const want of [`piece:${id}`, `r2_object:recipes/${id}.bin`, `r2_object:previews/${id}.png`, `r2_object:previews/${id}.small.jpg`, `r2_object:masters/draft/${id}/`]) assert.ok(ledger.includes(want), want);
  assert.deepEqual(env.CONSUMER_DB.raw.prepare("PRAGMA foreign_key_check").all(), []);
});

test("without a bucket binding the pieces step fails and is resumed, never skipped", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await member(env, call);
  const id = await keep(call, m.cookie, 3);
  const bucket = env.CONSUMER_BUCKET;
  env.CONSUMER_BUCKET = undefined;
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.acct);
  const r = await call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } });
  assert.notEqual(r.json?.state, "completed");
  assert.equal(count(env, "SELECT COUNT(*) n FROM pieces WHERE id = ?", id), 1, "nothing half-deleted");
  // The daily job resumes the failed request once the bucket is back.
  env.CONSUMER_BUCKET = bucket;
  env.RETENTION_ENABLED = "1";
  await worker.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, env, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(count(env, "SELECT COUNT(*) n FROM pieces WHERE id = ?", id), 0);
  assert.equal(count(env, "SELECT COUNT(*) n FROM accounts WHERE id = ?", m.acct), 0);
});

test("guest purge removes an idle guest together with its kept piece and objects", async () => {
  const env = pEnv({ RETENTION_ENABLED: "1" }), call = caller(worker, env);
  const m = await member(env, call);
  const id = await keep(call, m.cookie, 4);
  // Re-own the piece by an idle guest (the merge rule repoints the same way).
  const guest = seedAccount(env.CONSUMER_DB, "guest", { at: now() - 40 * 86400 });
  env.CONSUMER_DB.raw.prepare("UPDATE pieces SET account_id = ? WHERE id = ?").run(guest, id);
  await worker.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, env, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(count(env, "SELECT COUNT(*) n FROM accounts WHERE id = ?", guest), 0);
  assert.equal(count(env, "SELECT COUNT(*) n FROM pieces WHERE id = ?", id), 0);
  assert.deepEqual(env.CONSUMER_BUCKET.keys(`recipes/${id}`), []);
});

test("export section: kept pieces with the decrypted recipe, bands and preview file; other accounts and deleting pieces excluded", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await member(env, call);
  const a = await keep(call, m.cookie, 5);
  const b = await keep(call, m.cookie, 6);
  env.CONSUMER_DB.raw.prepare("UPDATE pieces SET status = 'deleting' WHERE id = ?").run(b);
  const files = [];
  const rows = await P.piecesExportSection.collect(env, { accountId: m.acct, addFile: (f) => files.push(f) });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, a);
  assert.deepEqual(rows[0].recipe, { schema_version: 1, points_q16: q16(syntheticRecipe(5)) });
  assert.match(rows[0].kept_number, /^[0-9a-f]{16,}$/);
  assert.deepEqual(rows[0].provenance, { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" });
  assert.deepEqual(files, [{ kind: "preview", key: `previews/${a}.png`, content_type: "image/png" }]);
  assert.equal(rows[0].file_n, 1);
  const other = seedMember(env.CONSUMER_DB, "other@example.com");
  assert.deepEqual(await P.piecesExportSection.collect(env, { accountId: other, addFile: () => 0 }), []);
  // A recipe object that is gone fails the build instead of dropping the piece.
  await env.CONSUMER_BUCKET.delete(`recipes/${a}.bin`);
  await assert.rejects(P.piecesExportSection.collect(env, { accountId: m.acct, addFile: () => 0 }), /recipe_missing/);
});
