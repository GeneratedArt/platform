// Review of main at cdfdd3a6: kept pieces and deletion. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { loadModule, loadWorker, caller } from "../../helpers/app.mjs";
import { makeEnv, seedMember, seedAccount, seedSession, captureLogs } from "../../helpers/env.mjs";
import { R2Shim } from "../../helpers/r2.mjs";
import { makePng } from "../../fixtures/consumer-png.mjs";
import { syntheticRecipe } from "../../fixtures/engine/synthetic.mjs";
import { loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const worker = W.default;
const quiet = async (f) => (await captureLogs(f)).result;
const now = () => Math.floor(Date.now() / 1000);
const E = (o = {}) => makeEnv({
  TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test",
  CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
  ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", ALERT_MOCK: "1", ANALYTICS_MOCK: "1", ...o,
});
async function give(call, cookie, purposes = ["make_artwork", "keep_recipe"]) {
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  const ids = {};
  for (const purpose of purposes) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(r.status < 300, r.text);
    ids[purpose] = r.json.consent?.id ?? r.json.id;
  }
  return ids;
}
const body = (seed) => ({
  schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
  recipe: { points_q16: syntheticRecipe(seed).points.map((p) => Math.round(p * 65535)) },
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
  preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
});
const keep = (call, cookie, seed) => call("POST", "/v1/pieces", { cookie, body: body(seed), headers: { "Idempotency-Key": randomUUID() } });
const retention = (env, at) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(env, at));
const objects = (env) => [...(env.CONSUMER_BUCKET.objects ?? env.CONSUMER_BUCKET.store ?? env.CONSUMER_BUCKET.map).keys()];

test("#77: a guest gives keep_recipe, thinks again and withdraws it, then signs in to an existing account: the member's older pieces survive the night", async () => {
  const env = E(), call = caller(worker, env), db = env.CONSUMER_DB;
  const m = seedMember(db, "member@example.test"); const ms = seedSession(db, m);
  await give(call, ms.cookie);
  for (const s of [1, 2]) assert.equal((await keep(call, ms.cookie, s)).status, 201);
  await new Promise((r) => setTimeout(r, 1100));
  const g = seedAccount(db, "guest"); const gs = seedSession(db, g);
  const ids = await give(call, gs.cookie);
  const w = await quiet(() => call("POST", `/v1/consents/${ids.keep_recipe}/withdraw`, { cookie: gs.cookie }));
  console.log("withdraw", w.status, JSON.stringify(w.json.effects));
  const st = await quiet(() => call("POST", "/v1/auth/email/start", { cookie: gs.cookie, body: { email: "member@example.test" } }));
  const code = /\b\d{6}\b/.exec(db.raw.prepare("SELECT text x FROM mail_mock_outbox WHERE template = 'sign_in_code'").get().x)[0];
  const v = await quiet(() => call("POST", "/v1/auth/email/verify", { cookie: gs.cookie, body: { challenge_id: st.json.challenge_id, code } }));
  assert.equal(v.json.merged, true, v.text);
  const n = () => db.raw.prepare("SELECT COUNT(*) n FROM pieces WHERE account_id = ?").get(m).n;
  console.log("after sign-in", n());
  const r = await retention(env, now());
  console.log("after the daily job", n(), JSON.stringify(r?.counts ?? r));
  assert.equal(n(), 2);
});

test("#77: a Keep that lands while the account is being deleted: the daily job finishes the deletion", async () => {
  const env = E(), call = caller(worker, env), db = env.CONSUMER_DB;
  const m = seedMember(db, "leaver@example.test"); const ms = seedSession(db, m);
  await give(call, ms.cookie);
  db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
  // The Keep has passed the session check and is about to write its rows when the deletion runs in another tab.
  const batch = db.batch.bind(db);
  let del, release;
  const gate = new Promise((r) => (release = r));
  let held = false;
  db.batch = async (s) => {
    if (!held && s.some((x) => /INSERT INTO pieces/.test(x.sql ?? ""))) { held = true; await gate; }
    return batch(s);
  };
  // Released after step 3 (pieces) listed nothing.
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { if (held && /DELETE FROM identities WHERE account_id/.test(sql)) release(); return prepare(sql); };
  const k = quiet(() => keep(call, ms.cookie, 5));
  while (!held) await new Promise((r) => setTimeout(r, 5));
  del = await quiet(() => call("DELETE", "/v1/account", { cookie: ms.cookie, body: { confirm: "DELETE", idempotency_key: "k".repeat(20) } }));
  const kr = await k;
  console.log("delete", del.status, del.json?.state, "keep", kr.status);
  for (let d = 1; d <= 5; d++) await retention(env, now() + d * 86400);
  console.log(db.raw.prepare("SELECT id, status FROM pieces").all(), db.raw.prepare("SELECT state, step, last_error FROM deletion_requests").all(), db.raw.prepare("SELECT id, deletion_state FROM accounts").all(), objects(env).filter((x) => !x.startsWith("ops/")));
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM pieces").get().n, 0);
  assert.deepEqual(objects(env).filter((x) => !x.startsWith("ops/")), []);
});

test("#77: a piece deleted (account deletion) between its row and its objects: no recipe is left in the bucket", async () => {
  const env = E(), call = caller(worker, env), db = env.CONSUMER_DB;
  const m = seedMember(db, "leaver2@example.test"); const ms = seedSession(db, m);
  await give(call, ms.cookie);
  db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
  const b = env.CONSUMER_BUCKET, put = b.put.bind(b);
  let once = false;
  b.put = async (k, ...r) => {
    if (!once && k.startsWith("recipes/")) { once = true; const d = await call("DELETE", "/v1/account", { cookie: ms.cookie, body: { confirm: "DELETE", idempotency_key: "k".repeat(20) } }); console.log("delete", d.status, d.json?.state); }
    return put(k, ...r);
  };
  const k = await quiet(() => keep(call, ms.cookie, 6));
  for (let d = 1; d <= 3; d++) await retention(env, now() + d * 86400);
  console.log("keep", k.status, objects(env).filter((x) => !x.startsWith("ops/")));
  assert.deepEqual(objects(env).filter((x) => !x.startsWith("ops/")), []);
});
