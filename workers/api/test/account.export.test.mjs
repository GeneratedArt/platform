// REL-310 (#94) self-serve export. Real router; fixture export sections for
// pieces, proofs and orders; in-memory R2; mock mail. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, captureLogs, now } from "./helpers/env.mjs";
import { R2Mem } from "./helpers/r2mem.mjs";
import { validate } from "./helpers/jsonschema.mjs";
import { apiDir } from "./helpers/d1.mjs";

const mod = await loadModule("test/helpers/export-worker.ts", "export-worker");
const worker = mod.default;
const { fx, registerFixtures, runExportJobs } = mod;
const schema = JSON.parse(readFileSync(join(apiDir, "schemas", "export.schema.json"), "utf8"));

const PIECE_KEY = randomBytes(32).toString("base64");
const envFor = (o = {}) =>
  makeEnv({
    EXPORT_ENABLED: "1",
    ACCOUNT_DELETE_ENABLED: "1",
    TURNSTILE_MOCK: "1",
    MAIL_TRANSPORT: "mock",
    MAIL_HMAC_KEY: "m".repeat(40),
    EMAIL_CODE_KEY: "e".repeat(48),
    PIECE_KEY_V1: PIECE_KEY,
    CONSUMER_BUCKET: new R2Mem(),
    ...o,
  });

let ipN = 0;
async function freshMember(call, email = `member${++ipN}@example.com`) {
  const s = await call("POST", "/v1/auth/email/start", { body: { email, turnstile_token: "mock-pass" }, ip: `10.8.${ipN % 250}.1` });
  assert.equal(s.status, 202, s.text);
  const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  if (!m.json?.messages?.length) throw new Error("mail-mock: " + m.status + " " + m.text);
  const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } });
  assert.equal(v.status, 200, v.text);
  return { accountId: v.json.account.id, cookie: `__Host-ga_c=${consumerCookieFrom(v.setCookies)}`, email };
}

const SENTINEL_POINTS = [7340033, 7340034, 7340035, 1234567];
const SENTINEL_KEPT = "4242aa";

function seedFixtures(env, accountId) {
  const previewKey = `previews/pc_${randomBytes(6).toString("hex")}.png`;
  const proofKey = `proofs/pf_${randomBytes(6).toString("hex")}.png`;
  env.CONSUMER_BUCKET.put(previewKey, new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
  env.CONSUMER_BUCKET.put(proofKey, new Uint8Array([137, 80, 78, 71, 9, 9]));
  const pieceId = `pc_${randomBytes(6).toString("hex")}`;
  fx.pieces.push({ id: pieceId, accountId, style_id: "flow", engine_version: "1.0.0", captured_at: now() - 3600, kept_number: SENTINEL_KEPT, points_q16: SENTINEL_POINTS, previewKey });
  fx.proofs.push({ id: `pf_${pieceId}`, accountId, piece_id: pieceId, master_sha256: "a".repeat(64), renderer_version: "r1", crop: { x: 0, y: 0, w: 1, h: 1 }, imageKey: proofKey });
  fx.orders.push({ ref: `GA-${randomBytes(3).toString("hex")}`, accountId, snapshot: { product: "pendant", total_minor: 12000 }, events: [{ type: "paid", at: now() - 100 }], address: { country: "FR" } });
  return { pieceId, previewKey, proofKey };
}

const get = (call, cookie, p) => call("GET", p, { cookie });

// ---------------------------------------------------------------- off / auth

test("flag off: every export route is 404", async () => {
  const env = envFor({ EXPORT_ENABLED: undefined });
  const call = caller(worker, env);
  const m = await freshMember(call);
  for (const [meth, p] of [["POST", "/v1/account/exports"], ["GET", "/v1/account/exports"], ["GET", "/v1/account/exports/exp_x/manifest"], ["GET", "/v1/account/exports/exp_x/files/1"]]) {
    const r = await call(meth, p, { cookie: m.cookie });
    assert.equal(r.status, 404, p);
  }
});

test("signed-out 401, guest 403 member_required, bad origin 403", async () => {
  const env = envFor();
  const call = caller(worker, env);
  assert.equal((await call("POST", "/v1/account/exports")).status, 401);
  const g = seedAccount(env.CONSUMER_DB, "guest");
  const { cookie } = seedSession(env.CONSUMER_DB, g);
  const r = await call("POST", "/v1/account/exports", { cookie });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "member_required");
  const m = await freshMember(call);
  const o = await call("POST", "/v1/account/exports", { cookie: m.cookie, origin: "https://evil.example" });
  assert.equal(o.status, 403);
});

test("reauth: a member session without a code in the last 10 minutes gets 403 reauth_required", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now() - 601, m.accountId);
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "reauth_required");
});

// ---------------------------------------------------------------- full flow

test("every section is registered: a member with nothing gets empty arrays, not unavailable", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 202);
  const man = await get(call, m.cookie, `/v1/account/exports/${r.json.id}/manifest`);
  assert.equal(man.status, 200, man.text);
  // All three are registered by src/index.ts (account/pieceParticipant.ts for
  // pieces and proofs, account/orderParticipant.ts for orders). A member with
  // nothing gets empty arrays; "unavailable" is for an unregistered section.
  assert.deepEqual(man.json.section_status, { pieces: "included", proofs: "included", orders: "included" });
  assert.deepEqual([man.json.pieces, man.json.proofs, man.json.orders], [[], [], []]);
  assert.deepEqual(validate(schema, man.json), []);
});

test("member with a kept piece and a paid order: ready, schema-valid manifest, recipe equals the stored one, files download", async () => {
  registerFixtures();
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  const { pieceId } = seedFixtures(env, m.accountId);
  // A consent event under this member.
  const pid = "prn_" + randomBytes(5).toString("hex");
  env.CONSUMER_DB.raw.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").run(pid, m.accountId, now());
  env.CONSUMER_DB.raw
    .prepare("INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES (?, ?, 'keep_recipe', 'given', '2026-11', 'h1', 'en', 1, '[]', '{}', ?)")
    .run("cev_" + pid, pid, now());

  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 202);
  assert.equal(r.json.status, "queued");
  const list = await get(call, m.cookie, "/v1/account/exports");
  assert.equal(list.json.exports[0].status, "ready");
  assert.equal(list.json.exports[0].file_count, 2);
  assert.equal(list.headers.get("cache-control"), "private, no-store");

  const man = await get(call, m.cookie, `/v1/account/exports/${r.json.id}/manifest`);
  assert.equal(man.status, 200);
  assert.match(man.headers.get("content-disposition"), /attachment; filename="generatedart-export\.json"/);
  assert.equal(man.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(validate(schema, man.json), []);
  const piece = man.json.pieces.find((p) => p.id === pieceId);
  assert.deepEqual(piece.recipe.points_q16, SENTINEL_POINTS);
  assert.equal(man.json.identities[0].value, m.email);
  assert.equal(man.json.consents.length, 1);
  assert.equal(man.json.orders.length, 1);
  // Object keys never appear in what the member downloads.
  assert.doesNotMatch(man.text, /previews\/|proofs\/|exports\//);

  const f1 = await call("GET", `/v1/account/exports/${r.json.id}/files/${piece.file_n}`, { cookie: m.cookie });
  assert.equal(f1.status, 200);
  assert.equal(f1.headers.get("content-type"), "image/png");
  assert.match(f1.headers.get("content-disposition"), /generatedart-export-1\.png/);
  assert.equal((await call("GET", `/v1/account/exports/${r.json.id}/files/9`, { cookie: m.cookie })).status, 404);

  // The stored object is sealed: no plaintext recipe or key in R2.
  const keys = env.CONSUMER_BUCKET.keys(`exports/${m.accountId}/`);
  assert.equal(keys.length, 1);
  const raw = Buffer.from(env.CONSUMER_BUCKET.objects.get(keys[0]).bytes).toString("latin1");
  assert.ok(!raw.includes(String(SENTINEL_POINTS[0])) && !raw.includes("previews/"));

  // Ready mail: links to /account/privacy/, carries no data or key.
  const mail = await call("GET", `/v1/internal/mail-mock?idempotency_key=export:${r.json.id}`);
  const text = mail.json.messages[0].text;
  assert.match(text, /account\/privacy/);
  for (const s of [String(SENTINEL_POINTS[0]), String(SENTINEL_KEPT), "exports/", "previews/", r.json.id]) assert.ok(!text.includes(s), `mail leaks ${s}`);
});

test("another account gets 404 on manifest and files", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const a = await freshMember(call);
  seedFixtures(env, a.accountId);
  const r = await call("POST", "/v1/account/exports", { cookie: a.cookie });
  const b = await freshMember(call);
  assert.equal((await get(call, b.cookie, `/v1/account/exports/${r.json.id}/manifest`)).status, 404);
  assert.equal((await get(call, b.cookie, `/v1/account/exports/${r.json.id}/files/1`)).status, 404);
  assert.equal((await get(call, b.cookie, "/v1/account/exports")).json.exports.length, 0);
});

test("a second request while queued returns the same id (200); after ready, a new one within 24 h is 429", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  env.CONSUMER_DB.raw.prepare("INSERT INTO data_exports (id, account_id, status, requested_at) VALUES ('exp_queuedfixture1', ?, 'queued', ?)").run(m.accountId, now());
  const again = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(again.status, 200);
  assert.equal(again.json.id, "exp_queuedfixture1");
  await runExportJobs(env);
  assert.equal(env.CONSUMER_DB.q("SELECT status FROM data_exports WHERE id = 'exp_queuedfixture1'")[0].status, "ready");
  const third = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(third.status, 429);
  assert.equal(third.json.error, "export_rate_limited");
  assert.ok(third.headers.get("retry-after"));
});

test("partial unique index: one open export per account", () => {
  const env = envFor();
  const a = seedAccount(env.CONSUMER_DB, "member");
  const ins = env.CONSUMER_DB.raw.prepare("INSERT INTO data_exports (id, account_id, status, requested_at) VALUES (?, ?, ?, 1)");
  ins.run("exp_a1", a, "queued");
  assert.throws(() => ins.run("exp_a2", a, "building"), /UNIQUE/);
  ins.run("exp_a3", a, "ready");
  ins.run("exp_a4", a, "failed");
});

test("expiry: after expires_at the manifest is 410 and the purge empties exports/{account}/", async () => {
  const env = envFor({ EXPORT_TTL_DAYS: "7" });
  const call = caller(worker, env);
  const m = await freshMember(call);
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(env.CONSUMER_BUCKET.keys(`exports/${m.accountId}/`).length, 1);
  const row = env.CONSUMER_DB.raw.prepare("SELECT expires_at, ready_at FROM data_exports WHERE id = ?").get(r.json.id);
  assert.equal(row.expires_at - row.ready_at, 7 * 86400);
  env.CONSUMER_DB.raw.prepare("UPDATE data_exports SET expires_at = ? WHERE id = ?").run(now() - 1, r.json.id);
  const gone = await get(call, m.cookie, `/v1/account/exports/${r.json.id}/manifest`);
  assert.equal(gone.status, 410);
  assert.equal(gone.json.error, "export_expired");
  const res = await runExportJobs(env);
  assert.equal(res.expired, 1);
  assert.deepEqual(env.CONSUMER_BUCKET.keys(`exports/${m.accountId}/`), []);
  assert.equal((await get(call, m.cookie, `/v1/account/exports/${r.json.id}/files/1`)).status, 410);
});

test("a stalled build is marked failed and a new request is allowed", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  env.CONSUMER_DB.raw.prepare("INSERT INTO data_exports (id, account_id, status, requested_at, started_at) VALUES ('exp_stalledfixt1', ?, 'building', ?, ?)").run(m.accountId, now() - 3600, now() - 3600);
  assert.equal((await get(call, m.cookie, "/v1/account/exports/exp_stalledfixt1/manifest")).status, 409);
  await runExportJobs(env);
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT status, error_code FROM data_exports WHERE id = 'exp_stalledfixt1'").get().error_code, "stalled");
  assert.equal((await call("POST", "/v1/account/exports", { cookie: m.cookie })).status, 202);
});

test("no key configured: the build fails closed with a code, nothing stored", async () => {
  const env = envFor({ PIECE_KEY_V1: undefined });
  const call = caller(worker, env);
  const m = await freshMember(call);
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 202);
  const row = env.CONSUMER_DB.raw.prepare("SELECT status, error_code FROM data_exports WHERE id = ?").get(r.json.id);
  assert.deepEqual({ ...row }, { status: "failed", error_code: "key_unconfigured" });
  assert.deepEqual(env.CONSUMER_BUCKET.keys("exports/"), []);
});

// ---------------------------------------------------------------- deletion

test("account deletion removes export rows and objects; the session is dead from the moment deletion starts", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(env.CONSUMER_BUCKET.keys(`exports/${m.accountId}/`).length, 1);
  env.CONSUMER_DB.raw.prepare("UPDATE accounts SET deletion_state = 'pending_orders' WHERE id = ?").run(m.accountId);
  const pending = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(pending.status, 401);
  assert.equal(pending.json.error, "session_expired");
  env.CONSUMER_DB.raw.prepare("UPDATE accounts SET deletion_state = 'active' WHERE id = ?").run(m.accountId);
  const d = await call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k".repeat(20) } });
  assert.equal(d.status, 202, d.text);
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM data_exports WHERE account_id = ?").get(m.accountId).n, 0);
  assert.deepEqual(env.CONSUMER_BUCKET.keys(`exports/${m.accountId}/`), []);
});

// ---------------------------------------------------------------- leaks

test("leak scan: recipe values, kept number and object keys appear only in the downloaded manifest", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call);
  seedFixtures(env, m.accountId);
  let id, manifestText;
  const logs = await captureLogs(async () => {
    const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
    id = r.json.id;
    await get(call, m.cookie, "/v1/account/exports");
    manifestText = (await get(call, m.cookie, `/v1/account/exports/${id}/manifest`)).text;
    await get(call, m.cookie, `/v1/account/exports/${id}/files/1`);
  });
  const all = logs.lines.join("\n") + JSON.stringify(env.CONSUMER_DB.q("SELECT * FROM mail_mock_outbox"));
  for (const s of [String(SENTINEL_POINTS[0]), String(SENTINEL_KEPT), "previews/", "proofs/", `exports/${m.accountId}`]) {
    assert.ok(!all.includes(s), `leaked ${s}`);
  }
  assert.ok(manifestText.includes(String(SENTINEL_POINTS[0])));
});

test("migration 0015 down file drops the table", () => {
  const env = envFor();
  env.CONSUMER_DB.raw.exec(readFileSync(join(apiDir, "migrations-consumer", "down", "0015_data_exports.down.sql"), "utf8"));
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'data_exports'").get().n, 0);
});
