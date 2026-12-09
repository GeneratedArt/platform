// REL-211 (#93) adapter contract: every real provider adapter passes the same suite.
// docs/contracts/connect-provider-adapter.md is the prose; this file is what CI runs.
// A new adapter joins by adding one entry to ADAPTERS; no framework code changes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, captureLogs } from "./helpers/env.mjs";

const worker = await loadWorker(); // the real Worker serves the consent routes
const { connectApp } = await loadModule("test/helpers/connect-app.ts", "connect-app");
const { googleHealth, GOOGLE_SCOPES } = await loadModule("src/connect/providers/googleHealth.ts", "conf-google");
const { mockProvider } = await loadModule("src/connect/providers/mock.ts", "conf-mock");

const API = "https://api.generatedart.com";
const baseEnv = {
  TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
  CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API,
};
const SENT = { token: "SENTINEL-ACCESS-TOKEN-7c1d", refresh: "SENTINEL-REFRESH-9e2a" };
const pathOf = (u) => { const x = new URL(u); return x.pathname + x.search; };

/**
 * One entry per adapter. `configured`/`unconfigured`: env overrides. `code(call, authUrl)`:
 * walk the provider side and return a code its exchange accepts. `upstream`: the fetch the
 * framework hands the adapter (counts calls; `refresh` makes the provider send a refresh token,
 * or null when the provider cannot). `access`: invite_only adapters get an invite seeded.
 */
const ADAPTERS = [
  {
    adapter: mockProvider,
    configured: { CONNECT_MOCK: "1" },
    unconfigured: { CONNECT_MOCK: undefined },
    async code(call, auth) {
      auth.searchParams.set("scenario", "granted");
      const back = await call("GET", pathOf(auth.toString()), { origin: null });
      return new URL(back.headers.get("location")).searchParams.get("code");
    },
    upstream: null,
    // The mock refuses a token it did not sign.
    refuseRevoke: (_up, token) => token.replace(/.$/, (ch) => (ch === "0" ? "1" : "0")),
  },
  {
    adapter: googleHealth,
    configured: { GOOGLE_HEALTH_CLIENT_ID: "cid.apps.example", GOOGLE_HEALTH_CLIENT_SECRET: "csecret", CONNECT_GOOGLE_HEALTH_MODE: "open" },
    unconfigured: { GOOGLE_HEALTH_CLIENT_ID: undefined, GOOGLE_HEALTH_CLIENT_SECRET: undefined, CONNECT_GOOGLE_HEALTH_MODE: "open" },
    code: async () => "4/0-synthetic-code",
    upstream: (state) => async (url, init) => {
      state.log.push(String(url));
      if (/revoke/.test(String(url))) { state.revokes = (state.revokes ?? 0) + 1; return new Response("{}", { status: state.revokeStatus ?? 200 }); }
      const body = { access_token: SENT.token, expires_in: 3599, token_type: "Bearer", scope: Object.values(GOOGLE_SCOPES).join(" ") };
      if (state.refresh) body.refresh_token = SENT.refresh;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
    // Google answers the revoke with an error.
    refuseRevoke: (up, token) => { up.revokeStatus = 400; return token; },
  },
];

function harness(c, envOver = c.configured) {
  const env = makeEnv({ ...baseEnv, ...envOver });
  const clock = { t: Math.floor(Date.now() / 1000) };
  const counts = { exchange: 0, revoke: 0 };
  const up = { log: [], refresh: false };
  // Spy on the real adapter: same behaviour, counted.
  const spy = {
    ...c.adapter,
    exchangeCode: (...a) => { counts.exchange++; return c.adapter.exchangeCode(...a); },
    revoke: (...a) => { counts.revoke++; return c.adapter.revoke(...a); },
  };
  const app = connectApp({ providers: () => [spy], now: () => clock.t, fetch: c.upstream ? c.upstream(up) : undefined });
  const call = caller({ fetch: (req, e, ctx) => app.fetch(req, e, ctx) }, env);
  return { env, call, clock, counts, up };
}

async function visitor(h) {
  const acct = seedAccount(h.env.CONSUMER_DB);
  const s = seedSession(h.env.CONSUMER_DB, acct);
  const cookies = new Map([["__Host-ga_c", s.token]]);
  const jar = {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    add: (lines) => { for (const l of lines) { const [nv] = l.split(";"); const i = nv.indexOf("="); const k = nv.slice(0, i); /max-age=0/i.test(l) ? cookies.delete(k) : cookies.set(k, nv.slice(i + 1)); } },
    get: (k) => cookies.get(k),
    delete: (k) => cookies.delete(k),
  };
  const real = caller(worker, h.env);
  const texts = (await real("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  const t = texts.texts.find((x) => x.purpose === "make_artwork");
  const r = await real("POST", "/v1/consents", { cookie: jar.header(), body: { purpose: "make_artwork", policy_version: texts.policy_version, text_hash: t.text_hash, age_18: true, locale: "en" } });
  assert.equal(r.status, 201);
  return { acct, jar };
}

async function start(h, c, v) {
  const s = await h.call("GET", `/v1/connect/${c.adapter.key}/start?return=make`, { cookie: v.jar.header(), origin: null });
  assert.equal(s.status, 302, JSON.stringify(s.json));
  v.jar.add(s.setCookies);
  return { auth: new URL(s.headers.get("location")), startCookie: v.jar.get("__Host-ga_cx") };
}
async function callback(h, c, v, { code, state }) {
  const cb = await h.call("GET", `/v1/connect/${c.adapter.key}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, { cookie: v.jar.header(), origin: null });
  v.jar.add(cb.setCookies);
  return cb;
}
const token = (h, c, v, cookie = v.jar.header()) => h.call("POST", `/v1/connect/${c.adapter.key}/token`, { cookie, body: {} });
const rows = (h) => h.env.CONSUMER_DB.raw.prepare("SELECT * FROM connect_attempts ORDER BY created_at").all();

for (const c of ADAPTERS) {
  const k = c.adapter.key;

  test(`[${k}] start: 302 to the provider with a 43-char state, S256 PKCE, the exact callback, our scopes only and no offline access`, async () => {
    const h = harness(c);
    const v = await visitor(h);
    const { auth } = await start(h, c, v);
    const q = auth.searchParams;
    assert.match(q.get("state"), /^[A-Za-z0-9_-]{43}$/);
    assert.match(q.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(q.get("code_challenge_method"), "S256");
    assert.equal(q.get("redirect_uri"), `${API}/v1/connect/${k}/callback`);
    assert.notEqual(q.get("access_type"), "offline");
    assert.ok(!/\b(openid|email|profile|offline_access)\b/.test(q.get("scope") ?? ""), q.get("scope"));
    assert.equal((q.get("scope") ?? "").split(" ").filter(Boolean).length, c.adapter.scopes.length);
    const [row] = rows(h);
    assert.equal(row.status, "started");
    assert.equal(row.provider, k);
  });

  test(`[${k}] state mismatch: error result, attempt in error, zero exchanges, token 409`, async () => {
    const h = harness(c);
    const v = await visitor(h);
    const { auth } = await start(h, c, v);
    const code = await c.code(h.call, new URL(auth));
    const cb = await callback(h, c, v, { code, state: auth.searchParams.get("state").slice(0, -2) + "xx" });
    assert.equal(cb.status, 303);
    assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=error`);
    assert.equal(rows(h)[0].status, "error");
    const t = await token(h, c, v);
    assert.deepEqual([t.status, t.json.error], [409, "connect_error"]);
    assert.equal(h.counts.exchange, 0);
  });

  test(`[${k}] token once (no-store, no refresh token in the answer), then 409; a replayed callback never exchanges again`, async () => {
    const h = harness(c);
    const v = await visitor(h);
    const { auth, startCookie } = await start(h, c, v);
    const state = auth.searchParams.get("state");
    const code = await c.code(h.call, new URL(auth));
    const cb = await callback(h, c, v, { code, state });
    assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=returned`);
    const t = await token(h, c, v);
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.equal(t.headers.get("cache-control"), "no-store");
    assert.equal(t.json.token_type, "Bearer");
    assert.equal(t.json.refresh_token, undefined);
    assert.equal(t.json.api_base, c.adapter.apiBase(h.env));
    v.jar.add(t.setCookies);
    assert.deepEqual([(await token(h, c, v)).status], [409]);
    // Replay the callback with the original flow cookie and without one.
    for (const cookie of [`${v.jar.header()}; __Host-ga_cx=${startCookie}`, v.jar.header()]) {
      const r = await h.call("GET", `/v1/connect/${k}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, { cookie, origin: null });
      assert.equal(r.headers.get("location"), `${ORIGIN}/make/?connect=error`);
    }
    assert.equal((await token(h, c, v, `${v.jar.header()}; __Host-ga_cx=${startCookie}`)).status, 409);
    assert.equal(h.counts.exchange, 1);
    assert.equal(rows(h)[0].status, "granted");
  });

  test(`[${k}] expiry: callback after 600 s → expired; token more than 120 s after the callback → connect_expired; no exchange`, async () => {
    const h = harness(c);
    const v = await visitor(h);
    const a = await start(h, c, v);
    const code = await c.code(h.call, new URL(a.auth));
    h.clock.t += 601;
    const cb = await callback(h, c, v, { code, state: a.auth.searchParams.get("state") });
    assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=expired`);
    assert.deepEqual([(await token(h, c, v)).json.error], ["connect_expired"]);

    const w = await visitor(h);
    const b = await start(h, c, w);
    await callback(h, c, w, { code: await c.code(h.call, new URL(b.auth)), state: b.auth.searchParams.get("state") });
    h.clock.t += 121;
    assert.deepEqual([(await token(h, c, w)).json.error], ["connect_expired"]);
    assert.equal(h.counts.exchange, 0);
  });

  test(`[${k}] unconfigured: start and token answer 503 connect_unconfigured and the callback stores nothing`, async () => {
    const h = harness(c, c.unconfigured);
    const v = await visitor(h);
    const s = await h.call("GET", `/v1/connect/${k}/start?return=make`, { cookie: v.jar.header(), origin: null });
    assert.deepEqual([s.status, s.json.error], [503, "connect_unconfigured"]);
    const t = await token(h, c, v);
    assert.deepEqual([t.status, t.json.error], [503, "connect_unconfigured"]);
    const cb = await h.call("GET", `/v1/connect/${k}/callback?code=x&state=y`, { cookie: v.jar.header(), origin: null });
    assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=error`);
    assert.equal(rows(h).length, 0);
  });

  if (c.upstream) {
    test(`[${k}] a refresh token from the provider is revoked and refused; nothing of it is kept`, async () => {
      const h = harness(c);
      h.up.refresh = true;
      const v = await visitor(h);
      const { auth } = await start(h, c, v);
      await callback(h, c, v, { code: await c.code(h.call, new URL(auth)), state: auth.searchParams.get("state") });
      const t = await token(h, c, v);
      assert.deepEqual([t.status, t.json.error, t.json.access_token], [502, "provider_misconfigured", undefined]);
      assert.equal(h.counts.revoke, 1);
      assert.ok(!JSON.stringify(rows(h)).includes("SENTINEL"));
    });
  }

  test(`[${k}] no storage and no leak: code, state and token appear in no table, KV entry, log line or redirect`, async () => {
    const h = harness(c);
    const v = await visitor(h);
    let code, state, tok;
    const locations = [];
    const { lines } = await captureLogs(async () => {
      const { auth } = await start(h, c, v);
      state = auth.searchParams.get("state");
      code = await c.code(h.call, new URL(auth));
      const cb = await callback(h, c, v, { code, state });
      locations.push(cb.headers.get("location"));
      tok = (await token(h, c, v)).json.access_token;
    });
    assert.ok(tok);
    const db = h.env.CONSUMER_DB.raw;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    const hay = {
      db: tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())).join("\n"),
      kv: JSON.stringify([...h.env.RATE_LIMIT.map, ...h.env.SESSIONS.map]),
      logs: lines.join("\n"),
      locations: locations.join("\n"),
    };
    for (const [where, text] of Object.entries(hay)) for (const s of [code, state, encodeURIComponent(state), tok]) assert.ok(!text.includes(s), `${s.slice(0, 10)}… in ${where}`);
    const cols = db.prepare("PRAGMA table_info(connect_attempts)").all().map((x) => x.name);
    // Times and hashes only: no column can hold a token, a code, a verifier or a secret.
    assert.ok(!cols.some((n) => /^(access_token|refresh_token|id_token|token|code|auth_code|code_verifier|verifier|state)$|_secret$/.test(n)), cols.join(","));
  });
}

// ---------------------------------------------------------------- disconnect (REL-207 #73)
// DELETE /v1/connect/{key}: at most one provider revoke and only with the token the page holds;
// local state ends either way; one connection event; a replay writes nothing new. After a
// disconnect the old flow is dead and a fresh connect works, through the same redirect contract
// (303 to ?connect=...). The issue text says 400 for state mismatch, replay and expiry; the
// framework answers navigations with a 303 instead (flagged on #93 for a decision).
const events = (h) => h.env.CONSUMER_DB.raw.prepare("SELECT * FROM connection_events").all();
const disconnect = (h, c, v, body) => h.call("DELETE", `/v1/connect/${c.adapter.key}`, { cookie: v.jar.header(), body });

async function connected(h, c) {
  const v = await visitor(h);
  const { auth, startCookie } = await start(h, c, v);
  const state = auth.searchParams.get("state");
  const code = await c.code(h.call, new URL(auth));
  await callback(h, c, v, { code, state });
  const t = await token(h, c, v);
  assert.equal(t.status, 200, JSON.stringify(t.json));
  v.jar.add(t.setCookies);
  return { v, state, code, startCookie, tok: t.json.access_token };
}

for (const c of ADAPTERS) {
  const k = c.adapter.key;

  test(`[${k}] disconnect with the page's token: one revoke, attempt revoked, one event; a replay revokes nothing and writes nothing`, async () => {
    const h = harness(c);
    const { v, tok } = await connected(h, c);
    const r = await disconnect(h, c, v, { reason: "user_disconnect", pieces: "keep", access_token: tok });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.provider_revoked, r.json.provider_action, r.json.already_disconnected, r.json.choice_applied], [true, null, false, "keep"]);
    assert.equal(h.counts.revoke, 1);
    assert.equal(rows(h)[0].status, "revoked");
    assert.equal(events(h).length, 1);
    const again = await disconnect(h, c, v, { reason: "user_disconnect", pieces: "keep" });
    assert.deepEqual([again.status, again.json.already_disconnected, again.json.consent_event_id], [200, true, null]);
    assert.equal(h.counts.revoke, 1, "no token, no second revoke");
    assert.equal(events(h).length, 1, "no second event");
  });

  test(`[${k}] failed revoke: the provider refuses, the answer says manual, and local state still ends with one event`, async () => {
    const h = harness(c);
    const { v, tok } = await connected(h, c);
    const sent = c.refuseRevoke(h.up, tok);
    const r = await disconnect(h, c, v, { reason: "user_disconnect", pieces: "keep", access_token: sent });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.provider_revoked, r.json.provider_action], [false, "manual"]);
    assert.equal(h.counts.revoke, 1, "one attempt, not retried");
    assert.equal(rows(h)[0].status, "revoked");
    assert.equal(events(h).length, 1);
  });

  test(`[${k}] after a disconnect: the old callback and flow cookie are dead (303 ?connect=error, no exchange, token 409); a fresh connect then works`, async () => {
    const h = harness(c);
    const { v, state, code, startCookie, tok } = await connected(h, c);
    await disconnect(h, c, v, { reason: "user_disconnect", pieces: "keep", access_token: tok });
    const exchanges = h.counts.exchange;
    for (const cookie of [`${v.jar.header()}; __Host-ga_cx=${startCookie}`, v.jar.header()]) {
      const r = await h.call("GET", `/v1/connect/${k}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, { cookie, origin: null });
      assert.equal(r.status, 303);
      assert.equal(r.headers.get("location"), `${ORIGIN}/make/?connect=error`);
    }
    assert.equal((await token(h, c, v, `${v.jar.header()}; __Host-ga_cx=${startCookie}`)).status, 409);
    assert.equal(h.counts.exchange, exchanges, "no exchange after the disconnect");

    // A fresh connect: new state, a new attempt, one more exchange, a new one-shot token.
    const again = await start(h, c, v);
    const state2 = again.auth.searchParams.get("state");
    assert.notEqual(state2, state);
    const cb = await callback(h, c, v, { code: await c.code(h.call, new URL(again.auth)), state: state2 });
    assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=returned`);
    const t2 = await token(h, c, v);
    assert.equal(t2.status, 200);
    assert.equal(h.counts.exchange, exchanges + 1);
    assert.deepEqual(rows(h).map((r) => r.status).sort(), ["granted", "revoked"]);
  });

  test(`[${k}] disconnect edge cases: no connection → 404; after_import ends the grant with no event; a bad body → 400; another session cannot disconnect`, async () => {
    const h = harness(c);
    const lone = await visitor(h);
    assert.deepEqual([(await disconnect(h, c, lone, { reason: "user_disconnect", pieces: "keep" })).json.error], ["no_connection"]);
    const { v, tok } = await connected(h, c);
    assert.equal((await disconnect(h, c, v, { reason: "user_disconnect" })).status, 400, "the choice is required");
    assert.equal((await disconnect(h, c, v, { reason: "after_import", pieces: "keep" })).status, 400);
    const other = await visitor(h);
    assert.deepEqual([(await disconnect(h, c, other, { reason: "user_disconnect", pieces: "keep" })).json.error], ["no_connection"], "another account's connection reads as none");
    const r = await disconnect(h, c, v, { reason: "after_import", access_token: tok });
    assert.deepEqual([r.status, r.json.provider_revoked], [200, true]);
    assert.equal(rows(h)[0].revoke_reason, "after_import");
    assert.equal(events(h).length, 0, "after_import records no disconnect event");
  });
}

// Integrated (REL-207 #73 on #211 + #223 + #228): two accounts connected through the same adapter.
// A's failed provider revoke and its repeated disconnect touch nothing of B's; A's fresh connect
// works; B then disconnects normally. Events and attempts stay with their own account.
const attemptsOf = (h, v) => h.env.CONSUMER_DB.raw.prepare("SELECT status, revoke_reason, pieces_choice FROM connect_attempts WHERE account_id = ? ORDER BY created_at, rowid").all(v.acct).map((r) => ({ ...r }));
const eventsOf = (h, v) => h.env.CONSUMER_DB.raw.prepare("SELECT e.choice FROM connection_events e JOIN connect_attempts a ON a.id = e.attempt_id WHERE a.account_id = ?").all(v.acct).map((r) => r.choice);

for (const c of ADAPTERS) {
  const k = c.adapter.key;
  test(`[${k}] two accounts: A's failed revoke and repeat disconnect leave B untouched; A connects again; B disconnects on its own`, async () => {
    const h = harness(c);
    const A = await connected(h, c);
    const B = await connected(h, c);
    assert.notEqual(A.v.acct, B.v.acct);

    // B's session cannot end A's grant, and A's cannot end B's: each only ever sees its own row.
    const sent = c.refuseRevoke(h.up, A.tok);
    const fa = await disconnect(h, c, A.v, { reason: "user_disconnect", pieces: "delete", access_token: sent });
    assert.equal(fa.status, 200, JSON.stringify(fa.json));
    assert.deepEqual([fa.json.provider_revoked, fa.json.provider_action, fa.json.choice_applied], [false, "manual", "delete"]);
    delete h.up.revokeStatus; // the provider answers normally again
    assert.deepEqual(attemptsOf(h, A.v), [{ status: "revoked", revoke_reason: "user_disconnect", pieces_choice: "delete" }]);
    assert.deepEqual(attemptsOf(h, B.v), [{ status: "granted", revoke_reason: null, pieces_choice: null }], "B's grant is untouched");

    // Repeat from A (a second tab, a retry): the stored choice wins and no event is written.
    // Without a token nothing reaches the provider. With the token, #73's order of work makes one
    // more provider revoke (step 1 runs whenever a token is supplied), which is how a person
    // retries after "manual"; local state does not change either way.
    const revokes = h.counts.revoke;
    const bare = await disconnect(h, c, A.v, { reason: "user_disconnect", pieces: "keep" });
    assert.deepEqual([bare.status, bare.json.already_disconnected, bare.json.choice_applied, bare.json.consent_event_id], [200, true, "delete", null]);
    assert.equal(h.counts.revoke, revokes, "no token, no provider call");
    const retry = await disconnect(h, c, A.v, { reason: "user_disconnect", pieces: "keep", access_token: A.tok });
    assert.deepEqual([retry.status, retry.json.already_disconnected, retry.json.choice_applied, retry.json.consent_event_id], [200, true, "delete", null]);
    assert.equal(h.counts.revoke, revokes + 1, "with the token: exactly one more provider attempt");
    assert.deepEqual([eventsOf(h, A.v), eventsOf(h, B.v)], [["delete"], []]);

    // A connects again through the supported redirect contract; B is still as it was.
    const again = await start(h, c, A.v);
    const cb = await callback(h, c, A.v, { code: await c.code(h.call, new URL(again.auth)), state: again.auth.searchParams.get("state") });
    assert.deepEqual([cb.status, cb.headers.get("location")], [303, `${ORIGIN}/make/?connect=returned`]);
    assert.equal((await token(h, c, A.v)).status, 200);
    assert.deepEqual(attemptsOf(h, A.v).map((r) => r.status), ["revoked", "granted"]);
    assert.deepEqual(attemptsOf(h, B.v).map((r) => r.status), ["granted"]);

    // B disconnects with its own token: one revoke that succeeds, B's own event only.
    const rb = await disconnect(h, c, B.v, { reason: "user_disconnect", pieces: "keep", access_token: B.tok });
    assert.deepEqual([rb.status, rb.json.provider_revoked, rb.json.already_disconnected], [200, true, false]);
    assert.deepEqual([eventsOf(h, A.v), eventsOf(h, B.v)], [["delete"], ["keep"]]);
    assert.deepEqual(attemptsOf(h, A.v).map((r) => r.status), ["revoked", "granted"], "A's new connection is untouched by B");
  });
}

test("every adapter the Worker can serve is in the conformance list", async () => {
  const { defaultProviders } = await loadModule("src/connect/providers/index.ts", "conf-index");
  const served = defaultProviders({ CONNECT_MOCK: "1" }).map((p) => p.key).sort();
  assert.deepEqual(served, ADAPTERS.map((c) => c.adapter.key).sort());
});
