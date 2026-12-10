// REL-103 (#43) / REL-101 (#32): sign-in across browsers and accounts.
// Two browsers on one member, sign-out scope, a second member in the same
// browser, recovery after an expired code, and error bodies that never echo
// the code or the address. Synthetic addresses only; mock mail and Turnstile.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, captureLogs, now } from "./helpers/env.mjs";

const worker = await loadWorker();
const authEnv = () => makeEnv({ TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });

const DRAFT_A = "3b241101-e2bb-4255-8caf-4136c566a962";
let ipN = 10;
async function signIn(call, email, cookie) {
  const body = cookie ? { email } : { email, turnstile_token: "mock-pass" };
  const s = await call("POST", "/v1/auth/email/start", { body, cookie, ip: `203.0.113.${ipN++}` });
  assert.equal(s.status, 202, s.text);
  const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code }, cookie });
  assert.equal(v.status, 200, v.text);
  return { cookie: `__Host-ga_c=${consumerCookieFrom(v.setCookies)}`, account: v.json.account.id, challenge: s.json.challenge_id, code };
}
const liveSessions = (env, account) => env.CONSUMER_DB.q("SELECT COUNT(*) n FROM sessions WHERE account_id = ? AND revoked_at IS NULL", account)[0].n;

test("two browsers on one member: each has its own session; sign-out in one revokes only that one", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const one = await signIn(call, "two-browsers@example.com");
  const two = await signIn(call, "two-browsers@example.com");
  assert.equal(two.account, one.account, "the same member");
  assert.notEqual(two.cookie, one.cookie, "a separate session");
  assert.equal(liveSessions(env, one.account), 2);
  for (const b of [one, two]) {
    const me = await call("GET", "/v1/session", { cookie: b.cookie });
    assert.equal(me.status, 200);
    assert.deepEqual([me.json.account.id, me.json.account.kind, me.json.has_email], [one.account, "member", true]);
  }

  const out = await call("POST", "/v1/session/logout", { cookie: one.cookie });
  assert.equal(out.status, 204);
  assert.equal((await call("GET", "/v1/session", { cookie: one.cookie })).status, 401, "browser one is signed out");
  const still = await call("GET", "/v1/session", { cookie: two.cookie });
  assert.equal(still.status, 200, "browser two is still signed in");
  assert.equal(still.json.account.id, one.account);
  assert.equal(liveSessions(env, one.account), 1);
  // Signing out twice changes nothing more.
  assert.equal((await call("POST", "/v1/session/logout", { cookie: one.cookie })).status, 204);
  assert.equal(liveSessions(env, one.account), 1);
});

test("a second member in the same browser never sees the first member's draft", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const a = await signIn(call, "first@example.com");
  const put = await call("PUT", "/v1/drafts/current", { cookie: a.cookie, body: { draft_id: DRAFT_A, entry_path: "import", style_id: "flow", step: 4 } });
  assert.ok(put.status === 200 || put.status === 201, put.text);
  assert.equal((await call("POST", "/v1/session/logout", { cookie: a.cookie })).status, 204);

  // B signs in with no session, then from a fresh guest (the usual /make/ path).
  const b = await signIn(call, "second@example.com");
  assert.notEqual(b.account, a.account);
  assert.equal((await call("GET", "/v1/drafts/current", { cookie: b.cookie })).status, 404, "no draft for B");
  const g = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  const guestCookie = `__Host-ga_c=${consumerCookieFrom(g.setCookies)}`;
  const b2 = await signIn(call, "second@example.com", guestCookie);
  assert.equal(b2.account, b.account, "merged into B");
  assert.equal((await call("GET", "/v1/drafts/current", { cookie: b2.cookie })).status, 404, "a draft-less guest brings nothing");
  // A's draft is A's alone, still there for A.
  assert.deepEqual(env.CONSUMER_DB.q("SELECT account_id, draft_id FROM drafts").map((r) => ({ ...r })), [{ account_id: a.account, draft_id: DRAFT_A }]);
  const a2 = await signIn(call, "first@example.com");
  const back = await call("GET", "/v1/drafts/current", { cookie: a2.cookie });
  assert.equal(back.status, 200);
  assert.equal(back.json.draft_id ?? back.json.draft?.draft_id, DRAFT_A);
});

test("expired code: 410 code_expired, then a fresh code for the same address signs in; the dead code stays dead", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s = await call("POST", "/v1/auth/email/start", { body: { email: "late@example.com", turnstile_token: "mock-pass" }, ip: "198.51.100.20" });
  const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
  env.CONSUMER_DB.raw.prepare("UPDATE email_challenges SET expires_at = ?").run(now() - 1);
  const ex = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } });
  assert.equal(ex.status, 410);
  assert.equal(ex.json.error, "code_expired");
  assert.equal(env.CONSUMER_DB.count("sessions"), 0);

  const ok = await signIn(call, "late@example.com");
  assert.equal(liveSessions(env, ok.account), 1, "recovered with a new code");
  const dead = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } });
  assert.notEqual(dead.status, 200, "the expired challenge never comes back");
  assert.equal(liveSessions(env, ok.account), 1);
});

test("error bodies and logs never carry the code or the address", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const email = "quiet@example.com";
  const { result, lines } = await captureLogs(async () => {
    const s = await call("POST", "/v1/auth/email/start", { body: { email, turnstile_token: "mock-pass" }, ip: "198.51.100.30" });
    const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
    const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    const bodies = [];
    for (let i = 0; i < 5; i++) bodies.push((await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code: wrong } })).text);
    bodies.push((await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } })).text);
    bodies.push((await call("POST", "/v1/auth/email/verify", { body: { challenge_id: "nope", code } })).text);
    return { code, wrong, bodies };
  });
  const { code, wrong, bodies } = result;
  assert.deepEqual(bodies.map((b) => JSON.parse(b).error).slice(0, 5), ["invalid_code", "invalid_code", "invalid_code", "invalid_code", "too_many_attempts"]);
  for (const text of [...bodies, ...lines]) {
    for (const secret of [code, wrong, email]) assert.ok(!text.includes(secret), `leaked ${secret === email ? "address" : "code"}: ${text.slice(0, 120)}`);
  }
});
