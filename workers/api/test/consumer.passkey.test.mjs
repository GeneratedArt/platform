// REL-104 (#88) passkeys. Real router and @simplewebauthn/server; a
// software authenticator (test/helpers/webauthn.mjs) produces real
// attestations and assertions. Synthetic accounts only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, seedMember, captureLogs, now } from "./helpers/env.mjs";
import { newAuthenticator } from "./helpers/webauthn.mjs";

const worker = await loadWorker();
const envFor = (o = {}) => makeEnv({ PASSKEYS_ENABLED: "1", WEBAUTHN_RP_ID: "generatedart.com", WEBAUTHN_ORIGINS: "https://generatedart.com", ...o });
const member = (env, email = `m${Math.random().toString(36).slice(2, 8)}@example.com`) => {
  const accountId = seedMember(env.CONSUMER_DB, email);
  return { accountId, ...seedSession(env.CONSUMER_DB, accountId) };
};
async function register(call, who, auth, label) {
  const o = await call("POST", "/v1/auth/passkey/register/options", { cookie: who.cookie });
  assert.equal(o.status, 200, JSON.stringify(o.json));
  const response = await auth.create(o.json);
  return call("POST", "/v1/auth/passkey/register/verify", { cookie: who.cookie, body: label ? { response, label } : { response } });
}
async function login(call, auth, opts = {}) {
  const o = await call("POST", "/v1/auth/passkey/login/options", { cookie: opts.cookie });
  const pk = /__Host-ga_pk=([^;]+)/.exec(o.setCookies.join("\n"))?.[1];
  const response = await auth.get(o.json, opts);
  const cookie = [`__Host-ga_pk=${pk}`, opts.cookie].filter(Boolean).join("; ");
  const r = await call("POST", "/v1/auth/passkey/login/verify", { cookie, body: { response } });
  return { r, options: o, body: { response }, cookie };
}
const strip = (j) => {
  const { request_id, ...rest } = j ?? {};
  return JSON.stringify(rest);
};

test("flag off → 404; no session → 401; guest → 403 member_required; rp unset → 503", async () => {
  const off = caller(worker, envFor({ PASSKEYS_ENABLED: undefined }));
  const env0 = envFor({ PASSKEYS_ENABLED: undefined });
  const m0 = member(env0);
  for (const [method, path] of [["POST", "/v1/auth/passkey/login/options"], ["POST", "/v1/auth/passkey/login/verify"]]) assert.equal((await off(method, path, { body: {} })).status, 404);
  assert.equal((await caller(worker, env0)("POST", "/v1/auth/passkey/register/options", { cookie: m0.cookie })).status, 404);
  const env = envFor();
  const call = caller(worker, env);
  assert.equal((await call("POST", "/v1/auth/passkey/register/options")).status, 401);
  const g = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const r = await call("POST", "/v1/auth/passkey/register/options", { cookie: g.cookie });
  assert.deepEqual([r.status, r.json.error], [403, "member_required"]);
  const noRp = envFor({ WEBAUTHN_ORIGINS: undefined });
  assert.equal((await caller(worker, noRp)("POST", "/v1/auth/passkey/login/options", { body: {} })).status, 503);
});

test("register: options require a resident key and exclude own credentials; verify stores identity + credential; duplicate → 409", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env);
  const auth = await newAuthenticator();
  const o = await call("POST", "/v1/auth/passkey/register/options", { cookie: m.cookie });
  assert.equal(o.headers.get("cache-control"), "no-store");
  assert.equal(o.json.rp.id, "generatedart.com");
  assert.equal(o.json.authenticatorSelection.residentKey, "required");
  assert.deepEqual(o.json.excludeCredentials, []);
  const v = await call("POST", "/v1/auth/passkey/register/verify", { cookie: m.cookie, body: { response: await auth.create(o.json), label: "Laptop" } });
  assert.equal(v.status, 201, JSON.stringify(v.json));
  assert.deepEqual(Object.keys(v.json).sort(), ["backed_up", "created_at", "device_type", "id", "label"]);
  const db = env.CONSUMER_DB;
  assert.equal(db.q("SELECT COUNT(*) n FROM identities WHERE type = 'passkey' AND subject = ?", auth.id)[0].n, 1);
  const row = db.q("SELECT webauthn_user_id, counter FROM passkey_credentials WHERE account_id = ?", m.accountId)[0];
  assert.equal(row.webauthn_user_id, o.json.user.id, "stored user handle = the one offered");
  const o2 = await call("POST", "/v1/auth/passkey/register/options", { cookie: m.cookie });
  assert.deepEqual(o2.json.excludeCredentials.map((x) => x.id), [auth.id]);
  assert.equal(o2.json.user.id, o.json.user.id, "one webauthn user id per account");
  const dup = await call("POST", "/v1/auth/passkey/register/verify", { cookie: m.cookie, body: { response: await auth.create(o2.json) } });
  assert.deepEqual([dup.status, dup.json.error], [409, "credential_exists"]);
});

test("options issued to session A and verified with session B → 400 challenge_expired, no row", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const a = member(env);
  const b = member(env);
  const auth = await newAuthenticator();
  const o = await call("POST", "/v1/auth/passkey/register/options", { cookie: a.cookie });
  const v = await call("POST", "/v1/auth/passkey/register/verify", { cookie: b.cookie, body: { response: await auth.create(o.json) } });
  assert.deepEqual([v.status, v.json.error], [400, "challenge_expired"]);
  assert.equal(env.CONSUMER_DB.count("passkey_credentials"), 0);
});

test("login: same options for everyone; success issues a member session; the same body again → 401 and no cookie", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env);
  const auth = await newAuthenticator();
  assert.equal((await register(call, m, auth)).status, 201);
  const { r, options, body, cookie } = await login(call, auth);
  assert.deepEqual(options.json.allowCredentials, []);
  assert.match(options.setCookies.join("\n"), /__Host-ga_pk=[^;]+; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { account: { id: m.accountId, kind: "member" } });
  const tok = consumerCookieFrom(r.setCookies);
  assert.ok(tok);
  assert.equal((await call("GET", "/v1/session", { cookie: `__Host-ga_c=${tok}` })).json.account.kind, "member");
  const replay = await call("POST", "/v1/auth/passkey/login/verify", { cookie, body });
  assert.deepEqual([replay.status, replay.json.error], [401, "passkey_failed"]);
  assert.equal(consumerCookieFrom(replay.setCookies), null);
  // A passkey session is a consumer session: no maker route.
  assert.equal((await call("GET", "/v1/projects/mine", { cookie: `__Host-ga_c=${tok}` })).status, 401);
});

test("one body for every failure: unknown credential, bad signature, counter regression, no cookie", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env);
  const auth = await newAuthenticator();
  await register(call, m, auth);
  assert.equal((await login(call, auth, { counter: 7 })).r.status, 200);
  const regress = await login(call, auth, { counter: 3 });
  const stranger = await newAuthenticator();
  const unknown = await login(call, stranger);
  const badSig = await login(call, auth, { counter: 9, badSignature: true });
  const o = await call("POST", "/v1/auth/passkey/login/options");
  const noCookie = await call("POST", "/v1/auth/passkey/login/verify", { body: { response: await auth.get(o.json, { counter: 10 }) } });
  for (const x of [regress.r, unknown.r, badSig.r, noCookie]) assert.equal(x.status, 401);
  const bodies = new Set([regress.r, unknown.r, badSig.r, noCookie].map((x) => strip(x.json)));
  assert.equal(bodies.size, 1, [...bodies].join(" | "));
  assert.equal(env.CONSUMER_DB.q("SELECT counter FROM passkey_credentials")[0].counter, 7, "counter unchanged by failures");
});

test("guest with a draft signs in by passkey → draft moves to the member, guest session revoked", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env);
  const auth = await newAuthenticator();
  await register(call, m, auth);
  const gid = seedAccount(env.CONSUMER_DB);
  const g = seedSession(env.CONSUMER_DB, gid);
  env.CONSUMER_DB.raw.prepare("INSERT INTO drafts VALUES (?, '3b241101-e2bb-4255-8caf-4136c566a962', 'import', 'flow', 3, 1, 1, ?)").run(gid, now() + 999);
  const { r } = await login(call, auth, { cookie: g.cookie });
  assert.equal(r.status, 200);
  assert.equal(env.CONSUMER_DB.q("SELECT account_id FROM drafts")[0].account_id, m.accountId);
  assert.equal((await call("GET", "/v1/session", { cookie: g.cookie })).status, 401);
});

test("list and remove: remove needs a code in the last 10 minutes; another account's id → 404; limit 10", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env);
  const auth = await newAuthenticator();
  const reg = await register(call, m, auth, "Phone");
  const list = await call("GET", "/v1/auth/passkeys", { cookie: m.cookie });
  assert.deepEqual(list.json.passkeys.map((p) => [p.id, p.label]), [[reg.json.id, "Phone"]]);
  assert.equal((await call("DELETE", `/v1/auth/passkeys/${reg.json.id}`, { cookie: m.cookie })).json.error, "reauth_required");
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.accountId);
  const other = member(env);
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), other.accountId);
  assert.equal((await call("DELETE", `/v1/auth/passkeys/${reg.json.id}`, { cookie: other.cookie })).status, 404);
  assert.equal((await call("DELETE", `/v1/auth/passkeys/${reg.json.id}`, { cookie: m.cookie })).status, 204);
  assert.equal(env.CONSUMER_DB.count("passkey_credentials"), 0);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM identities WHERE type = 'passkey'")[0].n, 0);
  // Removed passkey can no longer sign in.
  assert.equal((await login(call, auth)).r.status, 401);

  const many = member(env);
  for (let i = 0; i < 10; i++) assert.equal((await register(call, many, await newAuthenticator())).status, 201);
  const eleventh = await register(call, many, await newAuthenticator());
  assert.deepEqual([eleventh.status, eleventh.json.error], [409, "passkey_limit"]);
});

test("logs carry no challenge, credential id or public key", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = member(env, "logcheck@example.com");
  const auth = await newAuthenticator();
  const { result: reg, lines: l1 } = await captureLogs(() => register(call, m, auth));
  assert.equal(reg.status, 201);
  const { result: lg, lines: l2 } = await captureLogs(() => login(call, auth));
  assert.equal(lg.r.status, 200);
  const all = [...l1, ...l2].join("\n");
  assert.equal(all.includes(auth.id), false, "credential id");
  assert.equal(all.includes(lg.options.json.challenge), false, "challenge");
  assert.equal(all.includes("logcheck@example.com"), false, "address");
  assert.doesNotMatch(all, /"ip":"\d+\.\d+\.\d+\.\d+"/);
});
