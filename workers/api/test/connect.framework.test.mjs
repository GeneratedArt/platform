// REL-203 (#70): one-shot connection framework. The full flow runs through the real Worker
// entry with the built-in mock provider; call counting, the fake clock and the refresh-token
// guard use the same routes with an injected fake provider (test/helpers/connect-app.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, captureLogs } from "./helpers/env.mjs";
import { apiDir } from "./helpers/d1.mjs";
const { validate } = await loadModule("src/analytics/events.ts", "events");

const worker = await loadWorker();
const { connectApp } = await loadModule("test/helpers/connect-app.ts", "connect-app");
const { parseTableVars, checkProductionVars } = await import(join(apiDir, "scripts/check_prod_config.mjs"));

const KEY = "connect-state-key-for-tests-0123456789abcdef";
const API = "https://api.generatedart.com";
const cEnv = (o = {}) =>
  makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONNECT_STATE_KEY: KEY, CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API, CONNECT_MOCK: "1",
    ...o,
  });

/** A small cookie jar over Set-Cookie lines. */
function jar(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    add(setCookies) {
      for (const sc of setCookies) {
        const nv = sc.split(";")[0];
        const i = nv.indexOf("=");
        const name = nv.slice(0, i).trim();
        if (/max-age=0(;|$)/i.test(sc.replace(/\s/g, ""))) m.delete(name);
        else m.set(name, nv.slice(i + 1));
      }
    },
    header: () => [...m].map(([k, v]) => `${k}=${v}`).join("; "),
    get: (k) => m.get(k),
    set: (k, v) => m.set(k, v),
    delete: (k) => m.delete(k),
  };
}

async function giveConsent(call, cookie, purpose = "make_artwork") {
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  const text = t.texts.find((x) => x.purpose === purpose);
  const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
  assert.equal(r.status, 201);
  return r.json.consent.id;
}

async function visitor(env, { consent = true } = {}) {
  const acct = seedAccount(env.CONSUMER_DB);
  const s = seedSession(env.CONSUMER_DB, acct);
  const call = caller(worker, env);
  const consentId = consent ? await giveConsent(call, s.cookie) : null;
  return { acct, consentId, jar: jar({ "__Host-ga_c": s.token }) };
}

const rows = (env, table = "connect_attempts") => env.CONSUMER_DB.raw.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };

function fakeProvider(o = {}) {
  const calls = { exchange: 0, revoke: 0, codes: [] };
  const provider = {
    key: "fake",
    scopes: [{ key: "a", label: "A" }, { key: "b", label: "B" }],
    access: o.access ?? "open",
    deleteOnRevoke: "unknown",
    apiBase: () => "https://fake.example",
    isConfigured: () => o.configured !== false,
    authorizeUrl: (env, q) => `https://fake.example/authorize?state=${encodeURIComponent(q.state)}&code_challenge=${q.codeChallenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(q.redirectUri)}`,
    async exchangeCode(code) {
      calls.exchange++;
      calls.codes.push(code);
      return { access_token: o.token ?? "fake-token", token_type: "Bearer", expires_in: 3600, scopes_granted: o.granted ?? ["a", "b"], refresh_token_present: !!o.refresh };
    },
    async revoke() { calls.revoke++; return true; },
  };
  return { provider, calls };
}

function fakeApp(env, opts) {
  const clock = { t: Math.floor(Date.now() / 1000) };
  const emitted = [];
  const app = connectApp({ providers: () => [opts.provider], now: () => clock.t, emit: (e, p) => emitted.push([e, p]) });
  return { call: caller({ fetch: (req, e, ctx) => app.fetch(req, e, ctx) }, env), clock, emitted };
}

/** start → (provider) → callback with `code`; returns the parsed authorise URL and callback response. */
async function startAndReturn(call, v, provider, { code = "the-code", alterState = false } = {}) {
  const s = await call("GET", `/v1/connect/${provider}/start?return=make`, { cookie: v.jar.header(), origin: null });
  assert.equal(s.status, 302, JSON.stringify(s.json));
  v.jar.add(s.setCookies);
  const auth = new URL(s.headers.get("location"));
  const state = auth.searchParams.get("state");
  const cb = await call("GET", `/v1/connect/${provider}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(alterState ? state.slice(0, -2) + "xx" : state)}`, { cookie: v.jar.header(), origin: null });
  const startCookie = s.setCookies.find((x) => x.startsWith("__Host-ga_cx=")).split(";")[0].split("=")[1];
  v.jar.add(cb.setCookies);
  return { auth, state, cb, startCookie };
}

// ---------------------------------------------------------------- mock, real Worker entry

test("mock smoke: start 302 with state and S256 and no offline access → callback 303 returned → token once → 409", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const v = await visitor(env);

  const list = await call("GET", "/v1/connect", { cookie: v.jar.header(), origin: null });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual(list.json.providers.map((p) => p.key), ["google_health", "mock"]);
  assert.equal(list.json.providers.find((p) => p.key === "google_health").configured, false);

  const s = await call("GET", "/v1/connect/mock/start?return=make", { cookie: v.jar.header(), origin: null });
  assert.equal(s.status, 302);
  const conn = async () => (await call("GET", "/v1/connect", { cookie: v.jar.header(), origin: null })).json.providers.find((p) => p.key === "mock").connection.state;
  assert.equal(await conn(), "pending", "at the provider, not back yet");
  const auth = new URL(s.headers.get("location"));
  assert.equal(auth.origin + auth.pathname, `${API}/v1/connect/mock/provider/authorize`);
  assert.match(auth.searchParams.get("state"), /^[A-Za-z0-9_-]{43}$/);
  assert.match(auth.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.equal(auth.searchParams.get("redirect_uri"), `${API}/v1/connect/mock/callback`);
  assert.notEqual(auth.searchParams.get("access_type"), "offline");
  assert.ok(!/openid|email|profile/.test(auth.searchParams.get("scope")));
  // Exactly the mock's three read scopes, in its order: nothing extra is ever asked for (item 17).
  assert.equal(auth.searchParams.get("scope"), "heart_rate sleep activity");
  const cx = s.setCookies.find((x) => x.startsWith("__Host-ga_cx="));
  assert.match(cx, /HttpOnly/); assert.match(cx, /Secure/); assert.match(cx, /SameSite=Lax/); assert.match(cx, /Max-Age=600/); assert.match(cx, /Path=\//);
  v.jar.add(s.setCookies);

  // The mock's chooser page, then the granted scenario.
  const page = await call("GET", pathOf(auth.toString()), { origin: null });
  assert.equal(page.status, 200);
  assert.match(page.text, /Mock provider/);
  auth.searchParams.set("scenario", "granted");
  const back = await call("GET", pathOf(auth.toString()), { origin: null });
  assert.equal(back.status, 302);
  const cbUrl = back.headers.get("location");
  assert.ok(cbUrl.startsWith(`${API}/v1/connect/mock/callback?`));

  const cb = await call("GET", pathOf(cbUrl), { cookie: v.jar.header(), origin: null });
  assert.equal(cb.status, 303);
  assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=returned`);
  assert.equal(cb.headers.get("referrer-policy"), "no-referrer");
  assert.equal(cb.headers.get("cache-control"), "no-store");
  assert.match(cb.setCookies.find((x) => x.startsWith("__Host-ga_cx=")), /Max-Age=120/);
  v.jar.add(cb.setCookies);
  // Back on the page but not exchanged yet (e.g. the token request was lost): not "pending",
  // so the Connect card never calls a returned person "abandoned".
  assert.equal(await conn(), "none", "returned, not exchanged");

  const tok = await call("POST", "/v1/connect/mock/token", { cookie: v.jar.header(), body: {} });
  assert.equal(tok.status, 200, JSON.stringify(tok.json));
  assert.equal(tok.headers.get("cache-control"), "no-store");
  assert.equal(tok.headers.get("pragma"), "no-cache");
  assert.equal(tok.json.token_type, "Bearer");
  assert.deepEqual(tok.json.scopes_granted, ["heart_rate", "sleep", "activity"]);
  assert.deepEqual(tok.json.scopes_missing, []);
  assert.equal(tok.json.api_base, `${API}/v1/connect/mock/provider`);
  assert.ok(tok.setCookies.some((x) => /^__Host-ga_cx=;.*Max-Age=0/.test(x)), "flow cookie cleared");
  v.jar.add(tok.setCookies);

  const again = await call("POST", "/v1/connect/mock/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([again.status, again.json.error], [409, "connect_already_used"]);

  // The browser reads synthetic windows with the one-shot token; revoke ends it.
  const auth2 = { authorization: `Bearer ${tok.json.access_token}` };
  const ws = await call("GET", "/v1/connect/mock/provider/windows", { origin: null, headers: auth2 });
  assert.equal(ws.status, 200);
  assert.equal(ws.json.windows.length, 6);
  const one = await call("GET", `/v1/connect/mock/provider/windows/${ws.json.windows[0].id}`, { origin: null, headers: auth2 });
  assert.ok(one.json.samples.length > 100);
  for (const [data, status] of [["no_device", 400], ["revoked_401", 401], ["rate_limited", 429], ["empty", 200]]) {
    assert.equal((await call("GET", `/v1/connect/mock/provider/windows?data=${data}`, { origin: null, headers: auth2 })).status, status, data);
  }
  const live = await call("GET", "/v1/connect", { cookie: v.jar.header(), origin: null });
  assert.equal(live.json.providers.find((p) => p.key === "mock").connection.state, "live");
  assert.equal((await call("POST", "/v1/connect/mock/provider/revoke", { body: { token: tok.json.access_token } })).json.revoked, true);
  assert.equal((await call("GET", "/v1/connect/mock/provider/windows", { origin: null, headers: auth2 })).status, 401);
  const after = await call("GET", "/v1/connect", { cookie: v.jar.header(), origin: null });
  assert.equal(after.json.providers.find((p) => p.key === "mock").connection.state, "disconnected");

  // D3: the row holds no secret, and the scope list is ours.
  const [row] = rows(env);
  assert.equal(row.status, "revoked");
  assert.equal(row.consent_event_id, v.consentId);
  assert.ok(!JSON.stringify(row).includes(tok.json.access_token));
});

test("mock scenarios: partial grants a subset; denied and error return with their result; wrong redirect_uri and not_listed", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  for (const [scenario, result] of [["partial", "returned"], ["denied", "denied"], ["error", "error"]]) {
    const v = await visitor(env);
    const s = await call("GET", "/v1/connect/mock/start?return=connections", { cookie: v.jar.header(), origin: null });
    v.jar.add(s.setCookies);
    const auth = new URL(s.headers.get("location"));
    auth.searchParams.set("scenario", scenario);
    const back = await call("GET", pathOf(auth.toString()), { origin: null });
    const cb = await call("GET", pathOf(back.headers.get("location")), { cookie: v.jar.header(), origin: null });
    assert.equal(cb.headers.get("location"), `${ORIGIN}/account/connections/?connect=${result}`);
    v.jar.add(cb.setCookies);
    if (scenario === "partial") {
      const tok = await call("POST", "/v1/connect/mock/token", { cookie: v.jar.header(), body: {} });
      assert.deepEqual(tok.json.scopes_missing, ["sleep"]);
    } else {
      const tok = await call("POST", "/v1/connect/mock/token", { cookie: v.jar.header(), body: {} });
      assert.deepEqual([tok.status, tok.json.error], [409, scenario === "denied" ? "connect_denied" : "connect_error"]);
    }
  }
  // A redirect_uri other than the exact callback is refused by the mock.
  const bad = await call("GET", "/v1/connect/mock/provider/authorize?response_type=code&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&state=x&code_challenge=y&code_challenge_method=S256&scenario=granted", { origin: null });
  assert.equal(bad.status, 400);
  // not_listed is a dead end.
  const v = await visitor(env);
  const s = await call("GET", "/v1/connect/mock/start?return=make", { cookie: v.jar.header(), origin: null });
  const auth = new URL(s.headers.get("location"));
  auth.searchParams.set("scenario", "not_listed");
  const nl = await call("GET", pathOf(auth.toString()), { origin: null });
  assert.equal(nl.status, 200);
  assert.match(nl.text, /not available to your account/);
});

// ---------------------------------------------------------------- fake provider

test("state mismatch: row leaves started for error, redirect says error, zero exchanges, token 409 connect_error", async () => {
  const env = cEnv();
  const { provider, calls } = fakeProvider();
  const { call } = fakeApp(env, { provider });
  const v = await visitor(env);
  const { cb } = await startAndReturn(call, v, "fake", { alterState: true });
  assert.equal(cb.status, 303);
  assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=error`);
  assert.equal(rows(env)[0].status, "error");
  const tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [409, "connect_error"]);
  assert.equal(calls.exchange, 0);
});

test("replay: the original callback again, with and without the cookie, never causes a second exchange", async () => {
  const env = cEnv();
  const { provider, calls } = fakeProvider();
  const { call } = fakeApp(env, { provider });
  const v = await visitor(env);
  const { state, startCookie } = await startAndReturn(call, v, "fake");
  const tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
  assert.equal(tok.status, 200);
  assert.equal(calls.exchange, 1);
  const url = `/v1/connect/fake/callback?code=the-code&state=${encodeURIComponent(state)}`;
  // With the original (started) flow cookie value…
  const withCookie = await call("GET", url, { cookie: `${v.jar.header()}; __Host-ga_cx=${startCookie}`, origin: null });
  assert.equal(withCookie.headers.get("location"), `${ORIGIN}/make/?connect=error`);
  // …and without any flow cookie.
  v.jar.delete("__Host-ga_cx");
  const without = await call("GET", url, { cookie: v.jar.header(), origin: null });
  assert.equal(without.headers.get("location"), `${ORIGIN}/make/?connect=error`);
  const again = await call("POST", "/v1/connect/fake/token", { cookie: `${v.jar.header()}; __Host-ga_cx=${startCookie}`, body: {} });
  assert.equal(again.status, 409);
  assert.equal(calls.exchange, 1);
  assert.equal(rows(env)[0].status, "granted");
});

test("expiry (fake clock): callback at 601 s → expired; token 121 s after the callback → connect_expired", async () => {
  const env = cEnv();
  const { provider, calls } = fakeProvider();
  const { call, clock } = fakeApp(env, { provider });
  const v = await visitor(env);
  const s = await call("GET", "/v1/connect/fake/start?return=make", { cookie: v.jar.header(), origin: null });
  v.jar.add(s.setCookies);
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  clock.t += 601;
  const cb = await call("GET", `/v1/connect/fake/callback?code=c&state=${encodeURIComponent(state)}`, { cookie: v.jar.header(), origin: null });
  assert.equal(cb.headers.get("location"), `${ORIGIN}/make/?connect=expired`);
  assert.equal(rows(env)[0].status, "expired");
  v.jar.add(cb.setCookies);
  let tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [409, "connect_expired"]);

  const w = await visitor(env);
  await startAndReturn(call, w, "fake");
  clock.t += 121;
  tok = await call("POST", "/v1/connect/fake/token", { cookie: w.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [409, "connect_expired"]);
  assert.equal(calls.exchange, 0);
});

test("session binding and consent: other session refused with no exchange; no consent → 403 and no row; withdrawn before token → attempt ended, 403 consent_required", async () => {
  const env = cEnv();
  const { provider, calls } = fakeProvider();
  const { call } = fakeApp(env, { provider });
  const real = caller(worker, env);
  const v = await visitor(env);
  const other = await visitor(env);

  // Another session presents v's flow cookie at the callback: refused, row unchanged.
  const s = await call("GET", "/v1/connect/fake/start?return=make", { cookie: v.jar.header(), origin: null });
  v.jar.add(s.setCookies);
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  const cbOther = await call("GET", `/v1/connect/fake/callback?code=c&state=${encodeURIComponent(state)}`, { cookie: `${other.jar.header()}; __Host-ga_cx=${v.jar.get("__Host-ga_cx")}`, origin: null });
  assert.equal(cbOther.headers.get("location"), `${ORIGIN}/make/?connect=error`);
  assert.equal(rows(env)[0].status, "started");
  // The right session returns; then the other session presents the returned cookie at token.
  const cb = await call("GET", `/v1/connect/fake/callback?code=c&state=${encodeURIComponent(state)}`, { cookie: v.jar.header(), origin: null });
  v.jar.add(cb.setCookies);
  const tokOther = await call("POST", "/v1/connect/fake/token", { cookie: `${other.jar.header()}; __Host-ga_cx=${v.jar.get("__Host-ga_cx")}`, body: {} });
  assert.equal(tokOther.status, 409);
  assert.equal(calls.exchange, 0);
  assert.equal(rows(env)[0].status, "returned");

  // Consent withdrawn between callback and token: 403, no exchange.
  const w = await real("POST", `/v1/consents/${v.consentId}/withdraw`, { cookie: v.jar.header() });
  assert.equal(w.status, 200);
  // REL-608b (#74): the withdrawal itself ends the returned attempt (error/consent_withdrawn);
  // the token step says why (403 consent_required), so the page asks for consent again.
  const tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [403, "consent_required"]);
  assert.deepEqual(rows(env).map((r) => [r.status, r.error_code]), [["error", "consent_withdrawn"]]);
  assert.equal(calls.exchange, 0);

  // No consent at start: 403 consent_required and no row.
  const env2 = cEnv();
  const app2 = fakeApp(env2, { provider });
  const n = await visitor(env2, { consent: false });
  const r = await app2.call("GET", "/v1/connect/fake/start?return=make", { cookie: n.jar.header(), origin: null });
  assert.deepEqual([r.status, r.json.error], [403, "consent_required"]);
  assert.equal(rows(env2).length, 0);
  // As a navigation, the same refusal is a 303 back to the page.
  const nav = await app2.call("GET", "/v1/connect/fake/start?return=connections", { cookie: n.jar.header(), origin: null, headers: { "sec-fetch-mode": "navigate" } });
  assert.deepEqual([nav.status, nav.headers.get("location")], [303, `${ORIGIN}/account/connections/?connect=error`]);
  // Cross-site navigation is refused.
  const xs = await app2.call("GET", "/v1/connect/fake/start?return=make", { cookie: n.jar.header(), origin: null, headers: { "sec-fetch-site": "cross-site" } });
  assert.deepEqual([xs.status, xs.json.error], [403, "forbidden_origin"]);
  // Bad return target.
  assert.equal((await app2.call("GET", "/v1/connect/fake/start?return=elsewhere", { cookie: n.jar.header(), origin: null })).json.error, "invalid_return");
});

test("leak scan: sentinel code, state and token appear in no table, KV key or value, log line or Location", async () => {
  const SENT = { code: "SENTINEL-CODE-4c1e", token: "SENTINEL-TOKEN-9f2a" };
  const env = cEnv();
  const { provider } = fakeProvider({ token: SENT.token });
  const { call, emitted } = fakeApp(env, { provider });
  const v = await visitor(env);
  const locations = [];
  let state;
  const { lines } = await captureLogs(async () => {
    const r = await startAndReturn(call, v, "fake", { code: SENT.code });
    state = r.state;
    locations.push(r.cb.headers.get("location"));
    const tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
    assert.equal(tok.json.access_token, SENT.token);
    // a state-mismatch and an expired attempt too
    const w = await visitor(env);
    locations.push((await startAndReturn(call, w, "fake", { code: SENT.code, alterState: true })).cb.headers.get("location"));
  });
  const db = env.CONSUMER_DB.raw;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  const dump = tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())).join("\n");
  const kv = JSON.stringify([...env.RATE_LIMIT.map, ...env.SESSIONS.map]);
  const haystacks = { db: dump, kv, logs: lines.join("\n"), locations: locations.join("\n"), events: JSON.stringify(emitted) };
  for (const [where, text] of Object.entries(haystacks)) {
    for (const s of [SENT.code, SENT.token, state, encodeURIComponent(state)]) assert.ok(!text.includes(s), `${s.slice(0, 12)}… found in ${where}`);
  }
  assert.ok(lines.some((l) => l.includes('"msg":"connect"')), "connect log lines exist (fields only)");
  assert.deepEqual(emitted.map(([, p]) => p.result), ["granted", "error"]);
  // Item 19: every connect event passes the REL-604a allow-list exactly (no provider key, nothing extra).
  for (const [e, p] of emitted) assert.deepEqual(validate(e, p).ok, true, `${e} ${JSON.stringify(p)}`);
  assert.ok(emitted.every(([, p]) => Object.keys(p).join() === "result"));
});

test("configuration: google_health without a client → 503; mock without CONNECT_MOCK → 404; mock in production → 503 everywhere; prod config check", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const v = await visitor(env);
  const g = await call("GET", "/v1/connect/google_health/start?return=make", { cookie: v.jar.header(), origin: null });
  assert.deepEqual([g.status, g.json.error], [503, "connect_unconfigured"]);
  const gt = await call("POST", "/v1/connect/google_health/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([gt.status, gt.json.error], [503, "connect_unconfigured"]);

  const off = cEnv({ CONNECT_MOCK: undefined });
  const vo = await visitor(off);
  const callOff = caller(worker, off);
  assert.deepEqual([(await callOff("GET", "/v1/connect/mock/start?return=make", { cookie: vo.jar.header(), origin: null })).json.error], ["unknown_provider"]);
  assert.equal((await callOff("GET", "/v1/connect/mock/provider/authorize", { origin: null })).status, 404);
  assert.deepEqual((await callOff("GET", "/v1/connect", { cookie: vo.jar.header(), origin: null })).json.providers.map((p) => p.key), ["google_health"]);

  for (const prod of [{ SENTRY_ENVIRONMENT: "production" }, { ENVIRONMENT: "production" }]) {
    const pe = cEnv(prod);
    const vp = await visitor(pe);
    const cp = caller(worker, pe);
    for (const [m, path] of [["GET", "/v1/connect"], ["GET", "/v1/connect/mock/start?return=make"], ["GET", "/v1/connect/mock/callback?code=a&state=b"], ["POST", "/v1/connect/mock/token"], ["GET", "/v1/connect/mock/provider/authorize"]]) {
      const r = await cp(m, path, { cookie: vp.jar.header(), origin: m === "GET" ? null : undefined, body: m === "POST" ? {} : undefined });
      assert.deepEqual([r.status, r.json?.error], [503, "connect_misconfigured"], path);
    }
  }
  // A missing or short state key fails closed.
  const nokey = cEnv({ CONNECT_STATE_KEY: "short" });
  const vk = await visitor(nokey);
  assert.equal((await caller(worker, nokey)("GET", "/v1/connect/mock/start?return=make", { cookie: vk.jar.header(), origin: null })).json.error, "connect_unconfigured");

  assert.ok(checkProductionVars({ MAIL_TRANSPORT: "cloudflare", CONNECT_MOCK: "1" }).some((e) => e.includes("CONNECT_MOCK")));
  const vars = parseTableVars(readFileSync(join(apiDir, "wrangler.toml"), "utf8"), "env.production.vars");
  assert.equal(vars.CONNECT_MOCK, undefined, "CONNECT_MOCK must never be under [env.production.vars]");
});

test("refresh-token guard and invite gate", async () => {
  const env = cEnv();
  const { provider, calls } = fakeProvider({ refresh: true, token: "TOKEN-WITH-REFRESH" });
  const { call } = fakeApp(env, { provider });
  const v = await visitor(env);
  await startAndReturn(call, v, "fake");
  const tok = await call("POST", "/v1/connect/fake/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [502, "provider_misconfigured"]);
  assert.equal(tok.json.access_token, undefined);
  assert.equal(calls.revoke, 1);
  const [row] = rows(env);
  assert.deepEqual([row.status, row.error_code, row.scopes_granted], ["error", "provider_misconfigured", null]);
  assert.ok(!JSON.stringify(rows(env)).includes("TOKEN-WITH-REFRESH"));

  // invite_only: start refused until a valid code is redeemed; wrong, used and revoked codes look the same.
  const inv = fakeProvider({ access: "invite_only" });
  const app = fakeApp(env, { provider: inv.provider });
  const a = await visitor(env);
  const b = await visitor(env);
  let r = await app.call("GET", "/v1/connect/fake/start?return=make", { cookie: a.jar.header(), origin: null });
  assert.deepEqual([r.status, r.json.error], [403, "connect_invite_required"]);
  const hash = (code) => createHmac("sha256", KEY).update("invite:" + code).digest("hex");
  const db = env.CONSUMER_DB.raw;
  const t = Math.floor(Date.now() / 1000);
  db.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES ('i1','fake',?,?)").run(hash("GOOD-CODE-1"), t);
  db.prepare("INSERT INTO connect_invites (id, provider, code_hash, revoked_at, created_at) VALUES ('i2','fake',?,?,?)").run(hash("REVOKED-CODE"), t, t);
  const wrong = await app.call("POST", "/v1/connect/fake/invite", { cookie: a.jar.header(), body: { code: "NOPE" } });
  const revoked = await app.call("POST", "/v1/connect/fake/invite", { cookie: a.jar.header(), body: { code: "REVOKED-CODE" } });
  assert.deepEqual([wrong.status, wrong.json.error], [403, "invite_invalid"]);
  assert.deepEqual([revoked.status, revoked.json.error], [403, "invite_invalid"]);
  const good = await app.call("POST", "/v1/connect/fake/invite", { cookie: a.jar.header(), body: { code: "GOOD-CODE-1" } });
  assert.deepEqual([good.status, good.json], [200, { invited: true }]);
  const used = await app.call("POST", "/v1/connect/fake/invite", { cookie: b.jar.header(), body: { code: "GOOD-CODE-1" } });
  assert.deepEqual([used.status, used.json.error], [403, "invite_invalid"]);
  r = await app.call("GET", "/v1/connect/fake/start?return=make", { cookie: a.jar.header(), origin: null });
  assert.equal(r.status, 302);
  assert.ok(!JSON.stringify(rows(env, "connect_invites")).includes("GOOD-CODE-1"), "only the code's HMAC is stored");
  // Invite needs an allowed Origin.
  assert.equal((await app.call("POST", "/v1/connect/fake/invite", { cookie: a.jar.header(), origin: "https://evil.example", body: { code: "x" } })).status, 403);
});

test("a second start supersedes the open attempt (one open attempt per account and provider)", async () => {
  const env = cEnv();
  const { provider } = fakeProvider();
  const { call } = fakeApp(env, { provider });
  const v = await visitor(env);
  await call("GET", "/v1/connect/fake/start?return=make", { cookie: v.jar.header(), origin: null });
  await call("GET", "/v1/connect/fake/start?return=make", { cookie: v.jar.header(), origin: null });
  const rs = rows(env);
  assert.deepEqual(rs.map((r) => r.status).sort(), ["expired", "started"]);
});

test("mock exchange checks PKCE S256 and its own signature", async () => {
  const mock = await loadModule("src/connect/providers/mock.ts", "mock-provider");
  const st = await loadModule("src/connect/state.ts", "connect-state");
  const env = cEnv();
  const { verifier, challenge } = await st.pkcePair();
  // Obtain a real mock code through the authorise route, then exchange it directly.
  const call = caller(worker, env);
  const q = new URLSearchParams({ response_type: "code", redirect_uri: `${API}/v1/connect/mock/callback`, state: "s", code_challenge: challenge, code_challenge_method: "S256", scope: "heart_rate sleep", scenario: "granted" });
  const back = await call("GET", `/v1/connect/mock/provider/authorize?${q}`, { origin: null });
  const code = new URL(back.headers.get("location")).searchParams.get("code");
  const ctx = { env, attemptId: "attempt-0001", redirectUri: `${API}/v1/connect/mock/callback`, fetch };
  const ok = await mock.mockProvider.exchangeCode(code, verifier, ctx);
  assert.deepEqual(ok.scopes_granted, ["heart_rate", "sleep"]);
  await assert.rejects(mock.mockProvider.exchangeCode(code, (await st.pkcePair()).verifier, ctx), /provider_exchange_failed/);
  await assert.rejects(mock.mockProvider.exchangeCode(code.slice(0, -1) + (code.endsWith("0") ? "1" : "0"), verifier, ctx), /provider_exchange_failed/);
  await assert.rejects(mock.mockProvider.exchangeCode(code, verifier, { ...ctx, env: cEnv({ CONNECT_STATE_KEY: "another-key-0123456789abcdef0123456789" }) }), /provider_exchange_failed/);
});

test("flow cookie: sealed, tamper-evident, expires inside the payload", async () => {
  const st = await loadModule("src/connect/state.ts", "connect-state2");
  const t = 1_800_000_000;
  const v = await st.seal(KEY, { v: 1, phase: "started", attempt_id: "a1", state: "S", code_verifier: "V", exp: t + 600 });
  assert.ok(!v.includes("S\"") && !/code_verifier|attempt_id/.test(v), "opaque");
  assert.equal((await st.unseal(KEY, v, t)).state, "S");
  assert.equal(await st.unseal(KEY, v, t + 600), null, "expired");
  assert.equal(await st.unseal("other-key-0123456789abcdef0123456789ab", v, t), null, "wrong key");
  const [iv, ct] = v.split(".");
  const flipped = ct.slice(0, 5) + (ct[5] === "A" ? "B" : "A") + ct.slice(6);
  assert.equal(await st.unseal(KEY, `${iv}.${flipped}`, t), null, "tampered");
  assert.equal(await st.unseal(KEY, "garbage", t), null);
  assert.ok(st.safeEqual("abc", "abc") && !st.safeEqual("abc", "abd") && !st.safeEqual("abc", "abcd"));
});

test("google_health: authorise URL has exactly the three D1 scopes; a refresh_token from Google is revoked and refused", async () => {
  const { googleHealth, GOOGLE_SCOPES } = await loadModule("src/connect/providers/googleHealth.ts", "google-health");
  const env = cEnv({ GOOGLE_HEALTH_CLIENT_ID: "client-id.apps.example", GOOGLE_HEALTH_CLIENT_SECRET: "client-secret-value", CONNECT_GOOGLE_HEALTH_MODE: "open" });
  const fetchLog = [];
  let answer = { access_token: "ya29.SENTINEL", expires_in: 3599, token_type: "Bearer", scope: `${GOOGLE_SCOPES.sleep} ${GOOGLE_SCOPES.activity}`, refresh_token: "1//SENTINEL-REFRESH" };
  const fakeFetch = async (url, init) => { fetchLog.push({ url: String(url), body: String(init?.body ?? "") }); return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }); };
  const app = connectApp({ providers: () => [googleHealth], fetch: fakeFetch });
  const call = caller({ fetch: (req, e, ctx) => app.fetch(req, e, ctx) }, env);
  const v = await visitor(env);
  const s = await call("GET", "/v1/connect/google_health/start?return=make", { cookie: v.jar.header(), origin: null });
  assert.equal(s.status, 302);
  const u = new URL(s.headers.get("location"));
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(u.searchParams.get("scope").split(" ").sort(), Object.values(GOOGLE_SCOPES).sort());
  assert.equal(u.searchParams.get("scope").split(" ").length, 3);
  assert.ok(!/location|openid|email|profile/.test(u.searchParams.get("scope")));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("access_type"), "online");
  assert.equal(u.searchParams.get("redirect_uri"), `${API}/v1/connect/google_health/callback`);
  v.jar.add(s.setCookies);
  const cb = await call("GET", `/v1/connect/google_health/callback?code=4%2Fabc&state=${encodeURIComponent(u.searchParams.get("state"))}`, { cookie: v.jar.header(), origin: null });
  v.jar.add(cb.setCookies);
  const tok = await call("POST", "/v1/connect/google_health/token", { cookie: v.jar.header(), body: {} });
  assert.deepEqual([tok.status, tok.json.error], [502, "provider_misconfigured"]);
  assert.deepEqual(fetchLog.map((f) => f.url), ["https://oauth2.googleapis.com/token", "https://oauth2.googleapis.com/revoke"]);
  const ex = new URLSearchParams(fetchLog[0].body);
  assert.deepEqual([ex.get("grant_type"), ex.get("code"), ex.get("redirect_uri")], ["authorization_code", "4/abc", `${API}/v1/connect/google_health/callback`]);
  assert.match(ex.get("code_verifier"), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(rows(env)).includes("SENTINEL"));

  // Without a refresh token: partial grant is reported, api_base is the v4 base.
  delete answer.refresh_token;
  const w = await visitor(env);
  const s2 = await call("GET", "/v1/connect/google_health/start?return=make", { cookie: w.jar.header(), origin: null });
  w.jar.add(s2.setCookies);
  const st2 = new URL(s2.headers.get("location")).searchParams.get("state");
  w.jar.add((await call("GET", `/v1/connect/google_health/callback?code=c2&state=${encodeURIComponent(st2)}`, { cookie: w.jar.header(), origin: null })).setCookies);
  const ok = await call("POST", "/v1/connect/google_health/token", { cookie: w.jar.header(), body: {} });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.scopes_missing, ["health_metrics"]);
  assert.equal(ok.json.api_base, "https://health.googleapis.com/v4");
});

test("expiry sweep (REL-608b #74): the connect_expire cron job ends started, returned and exchanging rows past expiry and leaves live ones", async () => {
  const env = cEnv();
  const v = await visitor(env);
  const t = 1_800_000_000;
  const ins = env.CONSUMER_DB.raw.prepare(
    `INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, consent_event_id, created_at, expires_at, returned_at, granted_at, token_expires_at)
     VALUES (?, ?, 'h', ?, ?, ?, 'make', '[]', 'e', ?, ?, ?, ?, ?)`,
  );
  // [id, provider, status, created, expires, returned, granted, token_expires]
  const seed = [
    ["s_old", "p1", "started", t - 700, t - 100, null, null, null],
    ["s_new", "p2", "started", t - 10, t + 590, null, null, null],
    ["r_old", "p3", "returned", t - 300, t + 300, t - 200, null, null],
    ["r_new", "p4", "returned", t - 30, t + 570, t - 20, null, null],
    ["x_old", "p5", "exchanging", t - 900, t - 300, t - 400, null, null],
    ["x_new", "p6", "exchanging", t - 20, t + 580, t - 10, null, null],
    ["g", "p7", "granted", t - 900, t - 300, t - 890, t - 880, t + 2700],
  ];
  for (const [id, p, st, c, e, r, g, te] of seed) ins.run(id, v.acct, p, `sh-${id}`, st, c, e, r, g, te);
  const { expireOpenAttempts } = await loadModule("src/db/connect.ts", "connect-db-sweep");
  const { RETURNED_TTL_S } = await loadModule("src/connect/state.ts", "connect-state-sweep");
  assert.deepEqual(await expireOpenAttempts(env.CONSUMER_DB, t, RETURNED_TTL_S), { started: 1, returned: 1, exchanging: 1 });
  const by = Object.fromEntries(rows(env).map((r) => [r.id, [r.status, r.error_code]]));
  assert.deepEqual(by, {
    s_old: ["expired", "expired_unused"], s_new: ["started", null],
    r_old: ["expired", "expired_before_token"], r_new: ["returned", null],
    x_old: ["error", "exchange_interrupted"], x_new: ["exchanging", null],
    g: ["granted", null],
  });
  assert.deepEqual(await expireOpenAttempts(env.CONSUMER_DB, t, RETURNED_TTL_S), { started: 0, returned: 0, exchanging: 0 }, "idempotent");
  const C = await loadModule("src/cron.ts", "cron-connect-expire");
  assert.equal(typeof C.JOBS["* * * * *"].connect_expire, "function");
});
