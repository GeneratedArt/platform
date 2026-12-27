// REL-207 (#73): DELETE /v1/connect/:provider — revoke, keep-or-delete, forced deletion,
// replay after interruption, access control, provider-side 401 and the token leak check.
// Pieces are kept through the real POST /v1/pieces (synthetic recipes); connect routes run
// either through the real Worker entry or through connectApp with an injected provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const worker = await loadWorker();
const { connectApp, mockProvider, registerOrderHold } = await loadModule("test/helpers/connect-app.ts", "connect-app-disconnect");

const API = "https://api.generatedart.com";
const SENTINEL = "SENTINEL-TOKEN-7f3a9c";
const dEnv = (o = {}) =>
  makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API, CONNECT_MOCK: "1",
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
    ...o,
  });

const rows = (env, table) => env.CONSUMER_DB.raw.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));
const attempt = (env, id) => ({ ...env.CONSUMER_DB.raw.prepare("SELECT * FROM connect_attempts WHERE id = ?").get(id) });
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };

async function visitor(env, call) {
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(env.CONSUMER_DB, acct);
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.equal(r.status, 201);
  }
  return { acct, cookie: s.cookie, token: s.token };
}

/** Keeps one synthetic piece of the given source class; returns its id. */
async function keepPiece(call, cookie, source_class, seed) {
  const r = await call("POST", "/v1/pieces", {
    cookie,
    headers: { "Idempotency-Key": randomUUID() },
    body: {
      schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
      recipe: { points_q16: syntheticRecipe(seed).points.map((p) => Math.round(p * 65535)) },
      provenance: { source_class, signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
      preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
    },
  });
  assert.equal(r.status, 201, r.text);
  return r.json.piece?.id ?? r.json.id;
}

/** A granted attempt row, as REL-203's token step leaves it. */
function seedGranted(env, acct, provider, { at = Math.floor(Date.now() / 1000) } = {}) {
  const id = randomBytes(12).toString("base64url");
  env.CONSUMER_DB.raw
    .prepare(
      `INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES (?, ?, 'h', ?, ?, 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`,
    )
    .run(id, acct, provider, randomBytes(16).toString("hex"), at, at + 600, at, at + 3600);
  return id;
}

/** Real Worker for consent and pieces; connect routes from connectApp with the given providers. */
function apps(env, providers, { clock } = {}) {
  const emitted = [];
  const app = connectApp({ providers: () => providers, now: clock ? () => clock.t : undefined, emit: (e, p) => emitted.push([e, p]) });
  return { call: caller(worker, env), connect: caller({ fetch: (req, e, ctx) => app.fetch(req, e, ctx) }, env), emitted };
}

function countingMock() {
  const calls = { revoke: 0 };
  return { provider: { ...mockProvider, async revoke(token, ctx) { calls.revoke++; return mockProvider.revoke(token, ctx); } }, calls };
}

function fake(o = {}) {
  const calls = { revoke: 0, tokens: [] };
  return {
    calls,
    provider: {
      key: "fake", scopes: [{ key: "a", label: "A" }], access: "open", deleteOnRevoke: "unknown",
      deletePiecesOnDisconnect: o.forced ?? false,
      apiBase: () => "https://fake.example", isConfigured: () => true, authorizeUrl: () => "https://fake.example/a",
      async exchangeCode() { throw new Error("unused"); },
      async revoke(token) { calls.revoke++; calls.tokens.push(token); if (o.revokeThrows) throw new Error("network"); return o.revokeOk ?? true; },
    },
  };
}

/** The full mock grant through the given connect caller; returns the one-shot token. */
async function mockGrant(connect, v) {
  const jar = new Map([["__Host-ga_c", v.token]]);
  const cookie = () => [...jar].map(([k, x]) => `${k}=${x}`).join("; ");
  const take = (r) => { for (const sc of r.setCookies) { const [nv] = sc.split(";"); const i = nv.indexOf("="); jar.set(nv.slice(0, i), nv.slice(i + 1)); } };
  const s = await connect("GET", "/v1/connect/mock/start?return=connections", { cookie: cookie(), origin: null });
  assert.equal(s.status, 302, s.text);
  take(s);
  const auth = new URL(s.headers.get("location"));
  auth.searchParams.set("scenario", "granted");
  const back = await connect("GET", pathOf(auth.toString()), { origin: null });
  const cb = await connect("GET", pathOf(back.headers.get("location")), { cookie: cookie(), origin: null });
  assert.equal(cb.status, 303);
  take(cb);
  const tok = await connect("POST", "/v1/connect/mock/token", { cookie: cookie(), body: {} });
  assert.equal(tok.status, 200, tok.text);
  return tok.json;
}

const disconnect = (connect, cookie, provider, body, o = {}) => connect("DELETE", `/v1/connect/${provider}`, { cookie, body, ...o });

// ---------------------------------------------------------------------------------------

test("revoke with token + keep: one provider revoke, later data call 401, row revoked, all pieces kept, one event", async () => {
  const env = dEnv();
  const m = countingMock();
  const { call, connect, emitted } = apps(env, [m.provider]);
  const v = await visitor(env, call);
  const tok = await mockGrant(connect, v);
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const c2 = await keepPiece(call, v.cookie, "connect", 2);
  const imp = await keepPiece(call, v.cookie, "import", 3);

  const r = await disconnect(connect, v.cookie, "mock", { reason: "user_disconnect", pieces: "keep", access_token: tok.access_token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(m.calls.revoke, 1);
  assert.deepEqual(
    { ...r.json, consent_event_id: typeof r.json.consent_event_id },
    { provider: "mock", provider_revoked: true, provider_action: null, choice_applied: "keep", overridden: false,
      pieces: { deleted: 0, deferred_live_order: 0, kept: 2, failed: 0 }, deletes_later: false, consent_event_id: "string", already_disconnected: false },
  );
  const data = await connect("GET", "/v1/connect/mock/provider/windows", { origin: null, headers: { authorization: `Bearer ${tok.access_token}` } });
  assert.equal(data.status, 401);
  const row = attempt(env, tok.attempt_id);
  assert.equal(row.status, "revoked");
  assert.equal(row.revoke_reason, "user_disconnect");
  assert.equal(row.pieces_choice, "keep");
  assert.ok(row.disconnected_at > 0);
  for (const id of [c1, c2, imp]) assert.equal((await call("GET", `/v1/pieces/${id}`, { cookie: v.cookie, origin: null })).status, 200);

  const events = rows(env, "connection_events");
  assert.equal(events.length, 1);
  assert.deepEqual({ ...events[0], id: undefined, principal_id: undefined, created_at: undefined },
    { id: undefined, principal_id: undefined, created_at: undefined, attempt_id: tok.attempt_id, event_type: "connection_revoked", provider: "mock", choice: "keep", overridden: 0, reason: "user_disconnect" });
  assert.equal(events[0].id, r.json.consent_event_id);
  assert.deepEqual(emitted.filter(([e]) => e === "connection_revoked"), [["connection_revoked", {}]]);

  const list = await connect("GET", "/v1/connect", { cookie: v.cookie, origin: null });
  const conn = list.json.providers.find((p) => p.key === "mock");
  assert.equal(conn.delete_pieces_on_disconnect, false);
  assert.deepEqual({ ...conn.connection, disconnected_at: typeof conn.connection.disconnected_at },
    { state: "disconnected", attempt_id: tok.attempt_id, revoke_reason: "user_disconnect", disconnected_at: "number", pieces_choice: "keep" });
});

test("paid-order hold (D12/D13 left to commerce): Delete keeps a piece an order still needs and reports it as deferred_live_order", async () => {
  const env = dEnv();
  const m = countingMock();
  const { call, connect } = apps(env, [m.provider]);
  const v = await visitor(env, call);
  await mockGrant(connect, v);
  const paid = await keepPiece(call, v.cookie, "connect", 1);
  const plain = await keepPiece(call, v.cookie, "connect", 2);
  // A synthetic stand-in for REL-400's rule: this piece has a paid, unshipped order.
  const unregister = registerOrderHold(async (_env, pieceId) => pieceId === paid);
  try {
    const r = await disconnect(connect, v.cookie, "mock", { reason: "user_disconnect", pieces: "delete" });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.pieces, { deleted: 1, deferred_live_order: 1, kept: 0, failed: 0 });
    assert.equal((await call("GET", `/v1/pieces/${paid}`, { cookie: v.cookie, origin: null })).status, 200, "the held piece is still there");
    assert.ok(env.CONSUMER_BUCKET.keys().some((k) => k.includes(paid)), "its objects are kept");
    assert.equal((await call("GET", `/v1/pieces/${plain}`, { cookie: v.cookie, origin: null })).status, 404);
  } finally { unregister(); }
  // With no hold registered (today's default), the same request deletes everything it covers.
  const again = await disconnect(connect, v.cookie, "mock", { reason: "user_disconnect", pieces: "delete" });
  assert.equal(again.json.already_disconnected, true);
});

test("delete without a token: both connect pieces gone (404, no R2 objects), import piece stays, provider_action manual", async () => {
  const env = dEnv();
  const m = countingMock();
  const { call, connect } = apps(env, [m.provider]);
  const v = await visitor(env, call);
  const tok = await mockGrant(connect, v);
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const c2 = await keepPiece(call, v.cookie, "connect", 2);
  const imp = await keepPiece(call, v.cookie, "import", 3);

  const r = await disconnect(connect, v.cookie, "mock", { reason: "user_disconnect", pieces: "delete" });
  assert.equal(r.status, 200, r.text);
  assert.equal(m.calls.revoke, 0);
  assert.equal(r.json.provider_revoked, false);
  assert.equal(r.json.provider_action, "manual");
  assert.equal(r.json.choice_applied, "delete");
  assert.deepEqual(r.json.pieces, { deleted: 2, deferred_live_order: 0, kept: 0, failed: 0 });
  for (const id of [c1, c2]) {
    assert.equal((await call("GET", `/v1/pieces/${id}`, { cookie: v.cookie, origin: null })).status, 404);
    assert.deepEqual(env.CONSUMER_BUCKET.keys().filter((k) => k.includes(id)), env.CONSUMER_BUCKET.keys("ops/deletion-ledger/").filter((k) => k.endsWith(`/piece-${id}.json`)), "only the ledger entry");
  }
  assert.equal((await call("GET", `/v1/pieces/${imp}`, { cookie: v.cookie, origin: null })).status, 200);
  assert.ok(env.CONSUMER_BUCKET.keys().some((k) => k.includes(imp)));
  // Local state changed even though the provider was not told.
  assert.equal(attempt(env, tok.attempt_id).status, "revoked");
});

test("forced deletion: provider with deletePiecesOnDisconnect deletes on keep and answers overridden:true; no choice needed", async () => {
  const env = dEnv();
  const f = fake({ forced: true });
  const { call, connect } = apps(env, [f.provider]);
  const v = await visitor(env, call);
  seedGranted(env, v.acct, "fake");
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const c2 = await keepPiece(call, v.cookie, "connect", 2);

  const list = await connect("GET", "/v1/connect", { cookie: v.cookie, origin: null });
  assert.equal(list.json.providers[0].delete_pieces_on_disconnect, true);

  const r = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "keep" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choice_applied, "delete");
  assert.equal(r.json.overridden, true);
  assert.equal(r.json.pieces.deleted, 2);
  for (const id of [c1, c2]) assert.equal((await call("GET", `/v1/pieces/${id}`, { cookie: v.cookie, origin: null })).status, 404);
  assert.equal(rows(env, "connection_events")[0].overridden, 1);

  // Without any `pieces` field the forced provider is still accepted (no choice offered).
  const env2 = dEnv();
  const a2 = apps(env2, [fake({ forced: true }).provider]);
  const v2 = await visitor(env2, a2.call);
  seedGranted(env2, v2.acct, "fake");
  const r2 = await disconnect(a2.connect, v2.cookie, "fake", { reason: "user_disconnect" });
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.json.overridden, false);
  assert.equal(r2.json.choice_applied, "delete");
});

test("replay after interruption: no second event, already_disconnected, stored choice wins, leftover piece deleted", async () => {
  const env = dEnv();
  const f = fake();
  const { call, connect, emitted } = apps(env, [f.provider]);
  const v = await visitor(env, call);
  seedGranted(env, v.acct, "fake");
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const c2 = await keepPiece(call, v.cookie, "connect", 2);

  // Fault injected after the D1 batch: the first piece's R2 delete fails.
  env.CONSUMER_BUCKET.failNext("delete");
  const r1 = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "delete" });
  assert.equal(r1.status, 200, r1.text);
  assert.deepEqual(r1.json.pieces, { deleted: 1, deferred_live_order: 0, kept: 0, failed: 1 });
  assert.equal(rows(env, "pieces").length, 1);
  assert.equal(rows(env, "pieces")[0].status, "deleting");

  // The repeat asks for keep; the stored delete choice is applied and the leftover finished.
  const r2 = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "keep" });
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.json.already_disconnected, true);
  assert.equal(r2.json.consent_event_id, null);
  assert.equal(r2.json.choice_applied, "delete");
  assert.deepEqual(r2.json.pieces, { deleted: 1, deferred_live_order: 0, kept: 0, failed: 0 });
  assert.equal(rows(env, "pieces").length, 0);
  assert.deepEqual(env.CONSUMER_BUCKET.keys().filter((k) => (k.includes(c1) || k.includes(c2)) && !k.startsWith("ops/deletion-ledger/")), []);
  assert.equal(rows(env, "connection_events").length, 1);
  assert.equal(emitted.filter(([e]) => e === "connection_revoked").length, 1);
});

test("access control: other account 404 no_connection, no Origin 403, never connected 404, no session 401, bad bodies 400", async () => {
  const env = dEnv();
  const { call, connect } = apps(env, [fake().provider]);
  const a = await visitor(env, call), b = await visitor(env, call);
  const aAttempt = seedGranted(env, a.acct, "fake");
  const ok = { reason: "user_disconnect", pieces: "keep" };

  const other = await disconnect(connect, b.cookie, "fake", ok);
  assert.deepEqual([other.status, other.json.error], [404, "no_connection"]);
  assert.equal(attempt(env, aAttempt).status, "granted");
  const noOrigin = await disconnect(connect, a.cookie, "fake", ok, { origin: null });
  assert.deepEqual([noOrigin.status, noOrigin.json.error], [403, "origin_forbidden"]);
  const evil = await disconnect(connect, a.cookie, "fake", ok, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  const guest = seedAccount(env.CONSUMER_DB);
  const gs = seedSession(env.CONSUMER_DB, guest);
  const never = await disconnect(connect, gs.cookie, "fake", ok);
  assert.deepEqual([never.status, never.json.error], [404, "no_connection"]);
  assert.equal((await disconnect(connect, undefined, "fake", ok)).status, 401);
  assert.deepEqual([(await disconnect(connect, a.cookie, "nope", ok)).json.error], ["unknown_provider"]);
  for (const bad of [{}, { reason: "user_disconnect" }, { reason: "whatever" }, { reason: "user_disconnect", pieces: "maybe" },
    { reason: "after_import", pieces: "delete" }, { reason: "after_import", access_token: "" }, { reason: "after_import", access_token: "x".repeat(5000) }]) {
    const r = await disconnect(connect, a.cookie, "fake", bad);
    assert.deepEqual([r.status, r.json.error], [400, "invalid_request"], JSON.stringify(bad));
  }
  assert.equal(attempt(env, aAttempt).status, "granted");
  assert.equal(rows(env, "connection_events").length, 0);
});

test("rate limit: the 21st disconnect in an hour is 429", async () => {
  const env = dEnv();
  const { call, connect } = apps(env, [fake().provider]);
  const v = await visitor(env, call);
  seedGranted(env, v.acct, "fake");
  for (let i = 0; i < 20; i++) assert.equal((await disconnect(connect, v.cookie, "fake", { reason: "after_import" })).status, 200);
  assert.deepEqual([(await disconnect(connect, v.cookie, "fake", { reason: "after_import" })).status], [429]);
});

test("provider_401: row revoked with reason provider_401, no choice, no event, no piece deleted; list says so", async () => {
  const env = dEnv();
  const { call, connect, emitted } = apps(env, [fake().provider]);
  const v = await visitor(env, call);
  const id = seedGranted(env, v.acct, "fake");
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const r = await disconnect(connect, v.cookie, "fake", { reason: "provider_401" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.choice_applied, r.json.consent_event_id, r.json.pieces.deleted, r.json.provider_action], [null, null, 0, "manual"]);
  const row = attempt(env, id);
  assert.deepEqual([row.status, row.revoke_reason, row.disconnected_at, row.pieces_choice], ["revoked", "provider_401", null, null]);
  assert.equal(rows(env, "connection_events").length, 0);
  assert.equal((await call("GET", `/v1/pieces/${c1}`, { cookie: v.cookie, origin: null })).status, 200);
  const again = await disconnect(connect, v.cookie, "fake", { reason: "provider_401" });
  assert.equal(again.json.already_disconnected, true);
  assert.deepEqual(emitted, [["connection_revoked", {}]]);
  const list = await connect("GET", "/v1/connect", { cookie: v.cookie, origin: null });
  assert.deepEqual([list.json.providers[0].connection.state, list.json.providers[0].connection.revoke_reason], ["disconnected", "provider_401"]);
});

test("after_import then user_disconnect: grant ends with after_import; the later choice writes the event and keeps the reason", async () => {
  const env = dEnv();
  const f = fake();
  const { call, connect } = apps(env, [f.provider]);
  const v = await visitor(env, call);
  const id = seedGranted(env, v.acct, "fake");
  const r = await disconnect(connect, v.cookie, "fake", { reason: "after_import", access_token: "tok-1" });
  assert.deepEqual([r.status, r.json.provider_revoked, r.json.provider_action, r.json.choice_applied], [200, true, null, null]);
  assert.equal(f.calls.revoke, 1);
  assert.deepEqual([attempt(env, id).revoke_reason, attempt(env, id).disconnected_at], ["after_import", null]);
  const d = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "keep" });
  assert.deepEqual([d.status, d.json.already_disconnected, d.json.provider_revoked, d.json.provider_action], [200, false, false, "manual"]);
  assert.equal(f.calls.revoke, 1);
  assert.deepEqual([attempt(env, id).revoke_reason, attempt(env, id).pieces_choice], ["after_import", "keep"]);
  assert.equal(rows(env, "connection_events").length, 1);
});

test("provider revoke that throws or refuses: local state still changes, provider_action manual", async () => {
  for (const o of [{ revokeThrows: true }, { revokeOk: false }]) {
    const env = dEnv();
    const { call, connect } = apps(env, [fake(o).provider]);
    const v = await visitor(env, call);
    const id = seedGranted(env, v.acct, "fake");
    const r = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "keep", access_token: "tok" });
    assert.deepEqual([r.status, r.json.provider_revoked, r.json.provider_action], [200, false, "manual"]);
    assert.equal(attempt(env, id).status, "revoked");
  }
});

test("a second connection's delete leaves pieces kept at the first disconnect", async () => {
  const env = dEnv();
  const clock = { t: Math.floor(Date.now() / 1000) };
  const { call, connect } = apps(env, [fake().provider], { clock });
  const v = await visitor(env, call);
  seedGranted(env, v.acct, "fake", { at: clock.t - 100 });
  const old = await keepPiece(call, v.cookie, "connect", 1);
  env.CONSUMER_DB.raw.prepare("UPDATE pieces SET created_at = ? WHERE id = ?").run(clock.t - 50, old);
  clock.t -= 40;
  assert.equal((await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "keep" })).json.pieces.kept, 1);
  clock.t += 40;
  seedGranted(env, v.acct, "fake", { at: clock.t - 20 });
  const fresh = await keepPiece(call, v.cookie, "connect", 2);
  env.CONSUMER_DB.raw.prepare("UPDATE pieces SET created_at = ? WHERE id = ?").run(clock.t - 10, fresh);
  const r = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "delete" });
  assert.equal(r.json.pieces.deleted, 1);
  assert.equal((await call("GET", `/v1/pieces/${old}`, { cookie: v.cookie, origin: null })).status, 200);
  assert.equal((await call("GET", `/v1/pieces/${fresh}`, { cookie: v.cookie, origin: null })).status, 404);
  assert.equal(rows(env, "connection_events").length, 2);
});

test("leak check: the token sentinel reaches the provider once and appears in no log, table, KV key or value, or event", async () => {
  const env = dEnv();
  const f = fake();
  const { call, connect, emitted } = apps(env, [f.provider]);
  const v = await visitor(env, call);
  seedGranted(env, v.acct, "fake");
  await keepPiece(call, v.cookie, "connect", 1);
  const { result, lines } = await captureLogs(() => disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "delete", access_token: SENTINEL }));
  assert.equal(result.status, 200);
  assert.deepEqual(f.calls.tokens, [SENTINEL]);
  assert.ok(lines.some((l) => l.includes("connect_disconnect")), "a log line was written");
  assert.ok(!lines.join("\n").includes(SENTINEL));
  assert.ok(!result.text.includes(SENTINEL));
  const tables = env.CONSUMER_DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  for (const t of tables) assert.ok(!JSON.stringify(rows(env, t)).includes(SENTINEL), t);
  for (const kv of [env.RATE_LIMIT, env.SESSIONS]) assert.ok(!JSON.stringify([...kv.map]).includes(SENTINEL));
  assert.ok(!JSON.stringify(emitted).includes(SENTINEL));
  // Item 19: connection_revoked carries no property, as the REL-604a allow-list requires.
  const { validate } = await loadModule("src/analytics/events.ts", "events");
  for (const [e, p] of emitted) assert.equal(validate(e, p).ok, true, `${e} ${JSON.stringify(p)}`);
  assert.ok(!env.CONSUMER_BUCKET.keys().join().includes(SENTINEL));
});

// ---------------------------------------------------------------- browser modules

test("client flow: after_import sends the token once; pagehide uses keepalive until disarmed; 401 report has no token", async () => {
  const flow = await loadModule("client/connect/flow.ts", "connect-flow");
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.window = { GA_API_BASE: API };
  globalThis.fetch = async (url, init) => { sent.push({ url, ...init, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ provider_revoked: true, provider_action: null }), { status: 200, headers: { "content-type": "application/json" } }); };
  try {
    assert.deepEqual(await flow.endAfterImport("google_health", "tok"), { ok: true, provider_revoked: true, provider_action: null });
    assert.equal(await flow.reportProvider401("google_health"), true);
    const target = new EventTarget();
    let token = "tok2";
    const disarm = flow.armPagehideRevoke("google_health", () => token, target);
    target.dispatchEvent(new Event("pagehide"));
    token = null;
    target.dispatchEvent(new Event("pagehide"));
    token = "tok3";
    disarm();
    target.dispatchEvent(new Event("pagehide"));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(sent.map((s) => [s.url, s.method, s.credentials, s.keepalive, s.body]), [
      [`${API}/v1/connect/google_health`, "DELETE", "include", false, { reason: "after_import", access_token: "tok" }],
      [`${API}/v1/connect/google_health`, "DELETE", "include", false, { reason: "provider_401" }],
      [`${API}/v1/connect/google_health`, "DELETE", "include", true, { reason: "after_import", access_token: "tok2" }],
    ]);
  } finally {
    globalThis.fetch = origFetch;
    delete globalThis.window;
  }
});

test("client page helpers: row kinds and result text", async () => {
  const page = await loadModule("client/connections.ts", "connections-page");
  const c = (o) => ({ state: "none", attempt_id: null, revoke_reason: null, disconnected_at: null, pieces_choice: null, ...o });
  assert.equal(page.rowKind(c({ state: "live" })), "connected");
  assert.equal(page.rowKind(c({ state: "ended" })), "ended_choose");
  assert.equal(page.rowKind(c({ state: "disconnected", revoke_reason: "after_import" })), "ended_choose");
  assert.equal(page.rowKind(c({ state: "disconnected", revoke_reason: "provider_401" })), "lost_access");
  assert.equal(page.rowKind(c({ state: "disconnected", revoke_reason: "provider_401", disconnected_at: 1 })), "disconnected");
  assert.equal(page.rowKind(c({})), "not_connected");
  assert.equal(page.rowKind(c({ state: "pending" })), "pending");
  const r = (o) => ({ provider: "mock", provider_revoked: true, provider_action: null, choice_applied: "keep", overridden: false, pieces: { deleted: 0, deferred_live_order: 0, kept: 1, failed: 0 }, already_disconnected: false, ...o });
  assert.equal(page.resultText("X", r({})), "X is disconnected. 1 piece made from it is kept.");
  assert.equal(page.resultText("X", r({ choice_applied: "delete", overridden: true, provider_action: "manual", pieces: { deleted: 2, deferred_live_order: 0, kept: 0, failed: 1 } })),
    "X is disconnected. 2 pieces made from it were deleted. 1 could not be deleted. If you still see it in Your pieces, delete it there. X's terms require deleting them, so they were deleted. X did not confirm that our access ended. If GeneratedArt still appears in X's connected apps, remove it there.");
  assert.equal(page.resultText("X", r({ choice_applied: "delete", pieces: { deleted: 1, deferred_live_order: 1, kept: 0, failed: 0 } })),
    "X is disconnected. 1 piece made from it was deleted. 1 was not deleted, because an order still needs it. You find it in Your pieces, and can delete it there once that is done.");
  // Access was over already: the answer says nothing about it.
  assert.equal(page.resultText("X", r({ provider_action: "manual" }), true), "Your choice is recorded. 1 piece made from it is kept.");
});

test("GET /v1/connect names the pieces a disconnect acts on: the same number, this account's only, no kept number; what is left afterwards", async () => {
  const env = dEnv();
  const f = fake();
  const { call, connect } = apps(env, [f.provider]);
  const v = await visitor(env, call), other = await visitor(env, call);
  const read = async (who) => { const r = await connect("GET", "/v1/connect", { cookie: who.cookie, origin: null }); return { text: r.text, pieces: r.json.providers[0].pieces }; };
  assert.equal((await connect("GET", "/v1/connect", { origin: null })).status, 401, "no session, no answer");
  assert.equal((await read(v)).pieces, null, "no connection, nothing to act on");
  const now = Math.floor(Date.now() / 1000);
  const put = (id, seq) => env.CONSUMER_DB.raw.prepare("UPDATE pieces SET created_at = ?, kept_at = ? WHERE id = ?").run(now - 100 + seq, now - 100 + seq, id);

  // A piece from before an earlier disconnect is no longer part of the choice.
  const first = seedGranted(env, v.acct, "fake", { at: now - 500 });
  const old = await keepPiece(call, v.cookie, "connect", 1);
  put(old, -100);
  env.CONSUMER_DB.raw.prepare("UPDATE connect_attempts SET status = 'revoked', revoke_reason = 'user_disconnect', disconnected_at = ?, pieces_choice = 'keep' WHERE id = ?").run(now - 150, first);
  seedGranted(env, v.acct, "fake", { at: now - 120 });
  const ids = [];
  for (let i = 0; i < 8; i++) { ids.push(await keepPiece(call, v.cookie, "connect", 10 + i)); put(ids[i], i); }
  await keepPiece(call, v.cookie, "import", 30);
  seedGranted(env, other.acct, "fake", { at: now - 120 });
  const theirs = await keepPiece(call, other.cookie, "connect", 40);

  const mine = await read(v);
  assert.equal(mine.pieces.count, 8);
  assert.equal(mine.pieces.earlier, 1, "the one from before the earlier disconnect is said to exist, not named");
  assert.equal((await read(other)).pieces.earlier, 0);
  assert.deepEqual(mine.pieces.latest.map((p) => p.id), ids.slice(2).reverse(), "the newest six");
  assert.deepEqual(Object.keys(mine.pieces.latest[0]).sort(), ["id", "kept_at", "preview_url", "style_id"]);
  const kept = (await call("GET", `/v1/pieces/${ids[7]}`, { cookie: v.cookie, origin: null })).json.piece.kept_number;
  assert.ok(kept && !mine.text.includes(kept), "no kept number in the answer");
  assert.ok(!mine.text.includes(theirs) && !mine.text.includes(old));
  assert.deepEqual((await read(other)).pieces.latest.map((p) => p.id), [theirs]);

  const unregister = registerOrderHold(async (_env, id) => id === ids[0]);
  try {
    const r = await disconnect(connect, v.cookie, "fake", { reason: "user_disconnect", pieces: "delete" });
    assert.equal(r.json.pieces.deleted + r.json.pieces.deferred_live_order, mine.pieces.count, "the number shown is the number acted on");
  } finally { unregister(); }
  assert.deepEqual((await read(v)).pieces.latest.map((p) => p.id), [ids[0]], "what could not be deleted is still named");
  assert.equal((await read(other)).pieces.count, 1);
});

test("consent withdrawal (REL-608b #74): a live grant ends as consent_withdrawn, data calls 401, an open attempt ends; the later choice still applies", async () => {
  const env = dEnv();
  const m = countingMock();
  const { call, connect } = apps(env, [m.provider]);
  const v = await visitor(env, call);
  const tok = await mockGrant(connect, v);
  const c1 = await keepPiece(call, v.cookie, "connect", 1);
  const imp = await keepPiece(call, v.cookie, "import", 2);
  // A second, still-open attempt for another provider key (started, not yet returned).
  const now = Math.floor(Date.now() / 1000);
  env.CONSUMER_DB.raw
    .prepare(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, consent_event_id, created_at, expires_at) VALUES ('open1', ?, 'h', 'fake', 'sh-open1', 'started', 'make', '[]', 'e', ?, ?)`)
    .run(v.acct, now, now + 600);

  const given = env.CONSUMER_DB.raw.prepare("SELECT id FROM consent_events WHERE purpose = 'make_artwork' AND event_type = 'given'").get().id;
  const w = await call("POST", `/v1/consents/${given}/withdraw`, { cookie: v.cookie });
  assert.equal(w.status, 200, w.text);
  assert.ok(w.json.effects.includes("connections_ended"), JSON.stringify(w.json.effects));
  assert.equal(m.calls.revoke, 0, "the server holds no token, so nothing is sent to the provider");

  const row = attempt(env, tok.attempt_id);
  assert.deepEqual([row.status, row.revoke_reason, row.disconnected_at], ["revoked", "consent_withdrawn", null]);
  assert.deepEqual([attempt(env, "open1").status, attempt(env, "open1").error_code], ["error", "consent_withdrawn"]);
  const data = await connect("GET", "/v1/connect/mock/provider/windows", { origin: null, headers: { authorization: `Bearer ${tok.access_token}` } });
  assert.equal(data.status, 401, "the mock refuses the token at once");
  // No new connection without consent.
  assert.equal((await connect("GET", "/v1/connect/mock/start?return=make", { cookie: v.cookie, origin: null })).status, 403);
  // The connections page still asks keep or delete for this grant.
  const list = await connect("GET", "/v1/connect", { cookie: v.cookie, origin: null });
  const conn = list.json.providers.find((p) => p.key === "mock").connection;
  assert.deepEqual([conn.state, conn.revoke_reason, conn.disconnected_at], ["disconnected", "consent_withdrawn", null]);
  const { rowKind } = await loadModule("client/connections.ts", "connections-withdraw");
  assert.equal(rowKind(conn), "ended_choose");
  // Delete: the connect piece goes, the import piece stays; the reason stays consent_withdrawn.
  const r = await disconnect(connect, v.cookie, "mock", { reason: "user_disconnect", pieces: "delete" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.pieces.deleted, 1);
  assert.equal((await call("GET", `/v1/pieces/${c1}`, { cookie: v.cookie, origin: null })).status, 404);
  assert.equal((await call("GET", `/v1/pieces/${imp}`, { cookie: v.cookie, origin: null })).status, 200);
  assert.equal(attempt(env, tok.attempt_id).revoke_reason, "consent_withdrawn");
  // Withdrawing again writes nothing and ends nothing.
  assert.deepEqual((await call("POST", `/v1/consents/${given}/withdraw`, { cookie: v.cookie })).json.effects, []);
});
