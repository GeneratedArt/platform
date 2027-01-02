// #41: `account_upgraded` is sent once when a guest becomes a member by email code, and once for
// an account's first passkey. Synthetic addresses only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { newAuthenticator } from "./helpers/webauthn.mjs";

const worker = await loadWorker();
/** An Analytics Engine stand-in on the env, so the real sink is used and nothing is shared between tests. */
function setup(o = {}) {
  const points = [];
  const env = makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    PASSKEYS_ENABLED: "1", WEBAUTHN_RP_ID: "generatedart.com", WEBAUTHN_ORIGINS: "https://generatedart.com",
    LOG_STRICT: "1", ANALYTICS: { writeDataPoint: (p) => points.push(p) }, ...o,
  });
  return { env, call: caller(worker, env), upgrades: () => points.filter((p) => p.indexes[0] === "account_upgraded") };
}
const guest = async (call) => `__Host-ga_c=${consumerCookieFrom((await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } })).setCookies)}`;
/** Sign in with the mailed code. `onWrong` runs after a wrong code was refused, before the right one is sent. */
async function signIn(call, email, cookie, onWrong) {
  const s = await call("POST", "/v1/auth/email/start", { body: cookie ? { email } : { email, turnstile_token: "mock-pass" }, cookie, ip: "203.0.113.5" });
  assert.equal(s.status, 202);
  const mail = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(mail.json.messages[0].text)[1];
  const verify = (c) => call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code: c }, cookie });
  if (onWrong) {
    assert.ok((await verify(String((Number(code) + 1) % 1_000_000).padStart(6, "0"))).status >= 400);
    onWrong();
  }
  return verify(code);
}
const EMAIL = { indexes: ["account_upgraded"], blobs: ["account_upgraded", "email_code"], doubles: [1] };
const PASSKEY = { indexes: ["account_upgraded"], blobs: ["account_upgraded", "passkey"], doubles: [1] };

test("email code: a guest who becomes a member is one upgrade, with the method and nothing else", async () => {
  const { call, upgrades } = setup();
  const cookie = await guest(call);
  const v = await signIn(call, "visitor@example.com", cookie, () => assert.deepEqual(upgrades(), [], "a wrong code is not an upgrade"));
  assert.equal(v.json.upgraded, true);
  assert.deepEqual(upgrades(), [EMAIL]);
});

test("email code: signing in to an account that exists is not an upgrade, also from a guest session", async () => {
  const { env, call, upgrades } = setup();
  seedMember(env.CONSUMER_DB, "member@example.com");
  assert.equal((await signIn(call, "member@example.com")).status, 200);
  assert.equal((await signIn(call, "member@example.com", await guest(call))).json.merged, true);
  assert.deepEqual(upgrades(), []);
});

test("passkey: the first one on an account is one upgrade; a second device and a refused one are not", async () => {
  const { env, call, upgrades } = setup();
  const { cookie } = seedSession(env.CONSUMER_DB, seedMember(env.CONSUMER_DB, "member@example.com"));
  const register = async (auth, origin) => {
    const o = await call("POST", "/v1/auth/passkey/register/options", { cookie });
    const response = await auth.create(o.json);
    if (origin) response.response.clientDataJSON = btoa(JSON.stringify({ ...JSON.parse(atob(response.response.clientDataJSON.replace(/-/g, "+").replace(/_/g, "/"))), origin })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return call("POST", "/v1/auth/passkey/register/verify", { cookie, body: { response } });
  };
  assert.equal((await register(await newAuthenticator(), "https://evil.example")).status, 400);
  assert.deepEqual(upgrades(), []);
  const first = await newAuthenticator();
  assert.equal((await register(first)).status, 201);
  assert.deepEqual(upgrades(), [PASSKEY]);
  assert.equal((await register(first)).status, 409, "the same passkey again");
  assert.equal((await register(await newAuthenticator())).status, 201);
  assert.deepEqual(upgrades(), [PASSKEY], "a second device adds nothing");
});

test("a failing analytics service does not stop the sign-in", async () => {
  const { call } = setup({ ANALYTICS: { writeDataPoint() { throw new Error("down"); } } });
  const { result } = await captureLogs(async () => signIn(call, "visitor@example.com", await guest(call)));
  assert.deepEqual([result.status, result.json.upgraded], [200, true]);
});
