// REL-207 (#73) × REL-309 (#77): what a disconnect with "delete" could not delete.
// One piece whose order check fails does not stop the others, and the daily job
// (rule disconnected_pieces) finishes what an order or an error held back. It deletes
// for good, so every piece the choice did not surely cover has a test that it stays.
// Synthetic only: pieces are kept through the real POST /v1/pieces.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const worker = await loadWorker();
const { connectApp, registerOrderHold } = await loadModule("test/helpers/connect-app.ts", "connect-app-leftovers");
const { runRetention } = await loadModule("src/jobs/retention.ts", "retention-leftovers");
const page = await loadModule("client/connections.ts", "connections-leftovers");

const RULE = "disconnected_pieces";
const makeE = (o = {}) =>
  makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: "https://api.generatedart.com", CONNECT_MOCK: "1",
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
    RETENTION_ENABLED: "1", ...o,
  });
const raw = (env) => env.CONSUMER_DB.raw;
const NOW = Math.floor(Date.now() / 1000);
const daily = async (env) => (await captureLogs(() => runRetention(env))).result;
const alive = (env) => raw(env).prepare("SELECT id FROM pieces ORDER BY id").all().map((r) => r.id);

const provider = (key) => ({
  key, scopes: [{ key: "a", label: "A" }], access: "open", deleteOnRevoke: "unknown", deletePiecesOnDisconnect: false,
  apiBase: () => "https://fake.example", isConfigured: () => true, authorizeUrl: () => "https://fake.example/a",
  async exchangeCode() { throw new Error("unused"); }, async revoke() { return true; },
});

function app(env) {
  const a = connectApp({ providers: () => [provider("one"), provider("two")], emit: () => {} });
  return { call: caller(worker, env), connect: caller({ fetch: (req, e, ctx) => a.fetch(req, e, ctx) }, env) };
}

async function visitor(env, call) {
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(env.CONSUMER_DB, acct);
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.equal(r.status, 201);
  }
  return { acct, cookie: s.cookie };
}

let seed = 1;
/** Keeps one synthetic piece, made `at`. */
async function keep(env, call, who, source_class, at) {
  const r = await call("POST", "/v1/pieces", {
    cookie: who.cookie,
    headers: { "Idempotency-Key": randomUUID() },
    body: {
      schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
      recipe: { points_q16: syntheticRecipe(seed++).points.map((p) => Math.round(p * 65535)) },
      provenance: { source_class, signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
      preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
    },
  });
  assert.equal(r.status, 201, r.text);
  const id = r.json.piece?.id ?? r.json.id;
  raw(env).prepare("UPDATE pieces SET created_at = ?, kept_at = ? WHERE id = ?").run(at, at, id);
  return id;
}

function grant(env, who, key, at) {
  raw(env)
    .prepare(
      `INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES (?, ?, 'h', ?, ?, 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`,
    )
    .run(randomBytes(12).toString("base64url"), who.acct, key, randomBytes(16).toString("hex"), at, at + 600, at, at + 3600);
}
const end = (connect, who, key, pieces) => connect("DELETE", `/v1/connect/${key}`, { cookie: who.cookie, body: { reason: "user_disconnect", pieces } });
/** Moves an account's disconnects back, so that later ones and later pieces have their own second. */
const earlier = (env, who, by) => raw(env).prepare("UPDATE connect_attempts SET disconnected_at = disconnected_at - ? WHERE account_id = ? AND disconnected_at IS NOT NULL").run(by, who.acct);

/** Runs `fn` while an order holds these pieces; the check throws for `broken`. */
async function held(ids, fn, broken = []) {
  const off = registerOrderHold(async (_env, id) => { if (broken.includes(id)) throw new Error("the payment service did not answer"); return ids.includes(id); });
  try { return await fn(); } finally { off(); }
}

test("one piece whose order check fails counts as failed; the others are deleted and the answer is complete", async () => {
  const env = makeE();
  const { call, connect } = app(env);
  const v = await visitor(env, call);
  grant(env, v, "one", NOW - 300);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await keep(env, call, v, "connect", NOW - 200 + i));
  const r = await held([], () => end(connect, v, "one", "delete"), [ids[0]]);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.pieces, { deleted: 2, deferred_live_order: 0, kept: 0, failed: 1 });
  assert.deepEqual(alive(env), [ids[0]]);
});

test("the daily job finishes a delete that an order held back, and touches nothing else", async () => {
  const env = makeE();
  const { call, connect } = app(env);
  const v = await visitor(env, call), other = await visitor(env, call);
  grant(env, v, "one", NOW - 900);
  const old = await keep(env, call, v, "connect", NOW - 800);
  const file = await keep(env, call, v, "import", NOW - 700);
  const theirs = await keep(env, call, other, "connect", NOW - 800);
  const r = await held([old], () => end(connect, v, "one", "delete"));
  assert.deepEqual(r.json.pieces, { deleted: 0, deferred_live_order: 1, kept: 0, failed: 0 });
  earlier(env, v, 600);
  const after = await keep(env, call, v, "connect", NOW - 100);

  env.RETENTION_DRY_RUN = "1";
  assert.equal((await daily(env)).counts[RULE], 1, "a dry run counts it");
  assert.equal(alive(env).length, 4, "and deletes nothing");
  delete env.RETENTION_DRY_RUN;

  assert.equal((await daily(env)).counts[RULE], 1);
  assert.deepEqual(alive(env), [file, theirs, after].sort(), "the imported, the later and another person's piece stay");
  assert.ok(env.CONSUMER_BUCKET.keys().filter((k) => k.includes(old)).every((k) => k.startsWith("ops/deletion-ledger/")), "of its stored files only the note that it was deleted is left");
  assert.equal((await daily(env)).counts[RULE], 0);
});

test("the daily job leaves what was kept: a keep choice, and a later keep that covers a piece an order had held", async () => {
  const env = makeE();
  const { call, connect } = app(env);
  const a = await visitor(env, call), b = await visitor(env, call);
  grant(env, a, "one", NOW - 900);
  const kept = await keep(env, call, a, "connect", NOW - 800);
  assert.equal((await end(connect, a, "one", "keep")).json.pieces.kept, 1);

  grant(env, b, "one", NOW - 900);
  grant(env, b, "two", NOW - 890);
  const twice = await keep(env, call, b, "connect", NOW - 800);
  await held([twice], () => end(connect, b, "one", "delete"));
  earlier(env, b, 300);
  assert.equal((await end(connect, b, "two", "keep")).json.pieces.kept, 1, "the page named this piece and the person kept it");

  assert.equal((await daily(env)).counts[RULE], 0);
  assert.deepEqual(alive(env), [kept, twice].sort());
});

test("the daily job leaves an account that a guest was merged into: the guest's older pieces were not part of the choice", async () => {
  const env = makeE();
  const { call, connect } = app(env);
  const member = await visitor(env, call), guest = await visitor(env, call);
  const guests = await keep(env, call, guest, "connect", NOW - 800);
  grant(env, member, "one", NOW - 900);
  assert.equal((await end(connect, member, "one", "delete")).status, 200);
  // What a merge does (consumer/merge.ts): pieces and principals move to the member.
  for (const t of ["pieces", "consent_principals"]) raw(env).prepare(`UPDATE ${t} SET account_id = ? WHERE account_id = ?`).run(member.acct, guest.acct);
  assert.equal((await daily(env)).counts[RULE], 0);
  assert.deepEqual(alive(env), [guests]);
});

test("the answers say whether a piece that waits is deleted later, and the words follow", async () => {
  const text = (deletes_later, pieces) => page.resultText("One", { provider: "one", provider_revoked: true, provider_action: null, choice_applied: "delete", overridden: false, already_disconnected: false, deletes_later, pieces: { deleted: 1, deferred_live_order: 0, kept: 0, failed: 0, ...pieces } });
  assert.match(text(true, { deferred_live_order: 1 }), /1 was not deleted yet, because an order still needs it\. We delete it once that is done\.$/);
  assert.match(text(false, { deferred_live_order: 1 }), /1 was not deleted, because an order still needs it\. It stays in Your pieces until you delete it there\.$/);
  assert.match(text(true, { failed: 1 }), /1 could not be deleted\. We try again every day\. You can also delete it in Your pieces\.$/);
  assert.match(text(false, { failed: 1 }), /1 could not be deleted\. If you still see it in Your pieces, delete it there\.$/);

  for (const [vars, later] of [[{}, true], [{ RETENTION_ENABLED: undefined }, false], [{ RETENTION_DRY_RUN: "1" }, false]]) {
    const env = makeE(vars);
    const { call, connect } = app(env);
    const v = await visitor(env, call);
    grant(env, v, "one", NOW - 900);
    const id = await keep(env, call, v, "connect", NOW - 800);
    const list = async () => (await connect("GET", "/v1/connect", { cookie: v.cookie, origin: null })).json.providers.find((p) => p.provider === "one" || p.key === "one");
    assert.equal((await list()).pieces.deletes_later, later, JSON.stringify(vars));
    const r = await held([id], () => end(connect, v, "one", "delete"));
    assert.equal(r.json.deletes_later, later, JSON.stringify(vars));
  }
  // A merged account is left alone by the job, so the page does not promise it.
  const env = makeE();
  const { call, connect } = app(env);
  const v = await visitor(env, call), guest = await visitor(env, call);
  grant(env, v, "one", NOW - 900);
  raw(env).prepare("UPDATE consent_principals SET account_id = ? WHERE account_id = ?").run(v.acct, guest.acct);
  assert.equal((await end(connect, v, "one", "delete")).json.deletes_later, false);
});
