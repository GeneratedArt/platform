// One Turnstile helper for every public form (REL-102 #42, REL-103 #43,
// REL-507 #85). Exercises the shared verifyTurnstile and both existing
// consumer callers (guest session, email sign-in start) with mock tokens,
// and shows that the mock fails closed when ENVIRONMENT is production.
// The support request caller is covered in support.intake.test.mjs.
// Synthetic tokens only; the siteverify call is a stub.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv } from "./helpers/env.mjs";

const worker = await loadWorker();
const T = await loadModule("src/lib/turnstile.ts", "turnstile");

const ALLOWED = "https://www.generatedart.com";

async function withSiteverify(reply, fn) {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), form: init?.body });
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    return { result: await fn(), seen };
  } finally {
    globalThis.fetch = real;
  }
}

test("mock: mock-pass and mock-pass:<action> pass, anything else fails, no network", async () => {
  const env = { TURNSTILE_MOCK: "1" };
  const { result, seen } = await withSiteverify({ success: true }, async () => ({
    plain: await T.verifyTurnstile(env, "mock-pass", { action: "support_request" }),
    scoped: await T.verifyTurnstile(env, "mock-pass:support_request", { action: "support_request" }),
    other: await T.verifyTurnstile(env, "mock-pass:guest_session", { action: "support_request" }),
    wrong: await T.verifyTurnstile(env, "synthetic-pass", { action: "support_request" }),
    missing: await T.verifyTurnstile(env, undefined, { action: "support_request" }),
  }));
  assert.deepEqual(result.plain, { ok: true });
  assert.deepEqual(result.scoped, { ok: true });
  assert.deepEqual(result.other, { ok: false, code: "turnstile_failed" });
  assert.deepEqual(result.wrong, { ok: false, code: "turnstile_failed" });
  assert.deepEqual(result.missing, { ok: false, code: "turnstile_failed" });
  assert.equal(seen.length, 0);
  assert.equal(T.turnstileConfigured(env), true);
});

test("mock in production fails closed: unconfigured, every token refused, no network", async () => {
  for (const env of [
    { TURNSTILE_MOCK: "1", ENVIRONMENT: "production" },
    { TURNSTILE_MOCK: "1", SENTRY_ENVIRONMENT: "production" },
    { TURNSTILE_MOCK: "1", ENVIRONMENT: "production", TURNSTILE_SECRET_KEY: "synthetic-secret" },
  ]) {
    const { result, seen } = await withSiteverify({ success: true, action: "x", hostname: "www.generatedart.com" }, () =>
      T.verifyTurnstile(env, "mock-pass", { action: "x" }),
    );
    assert.deepEqual(result, { ok: false, code: "turnstile_unconfigured" });
    assert.equal(seen.length, 0);
    assert.equal(T.turnstileConfigured(env), false);
  }
});

test("siteverify: success needs matching action and allowed hostname; errors fail closed", async () => {
  const env = { TURNSTILE_SECRET_KEY: "synthetic-secret", ALLOWED_ORIGINS: ALLOWED, ENVIRONMENT: "production" };
  const opts = { action: "support_request", remoteIp: "203.0.113.9" };
  const ok = await withSiteverify({ success: true, action: "support_request", hostname: "www.generatedart.com" }, () => T.verifyTurnstile(env, "tok", opts));
  assert.deepEqual(ok.result, { ok: true });
  assert.equal(ok.seen.length, 1);
  assert.equal(ok.seen[0].url, T.SITEVERIFY_URL);
  assert.equal(ok.seen[0].form.get("remoteip"), "203.0.113.9");
  for (const reply of [
    { success: false },
    { success: true, action: "guest_session", hostname: "www.generatedart.com" },
    { success: true, action: "support_request", hostname: "evil.example" },
    new Error("network down"),
  ]) {
    const r = await withSiteverify(reply, () => T.verifyTurnstile(env, "tok", opts));
    assert.deepEqual(r.result, { ok: false, code: "turnstile_failed" });
  }
  const none = await withSiteverify({ success: true }, () => T.verifyTurnstile({ ALLOWED_ORIGINS: ALLOWED }, "tok", opts));
  assert.deepEqual(none.result, { ok: false, code: "turnstile_unconfigured" });
  assert.equal(none.seen.length, 0);
});

test("guest session caller: mock-pass creates a session, a wrong token is 403, mock in production is 503 with no row", async () => {
  const env = makeEnv({ TURNSTILE_MOCK: "1" });
  const call = caller(worker, env);
  const good = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass:guest_session" } });
  assert.ok(good.status === 200 || good.status === 201, `status ${good.status}`);
  const bad = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass:email_start" } });
  assert.equal(bad.status, 403);
  assert.equal(bad.json.error, "turnstile_failed");

  const prod = makeEnv({ TURNSTILE_MOCK: "1", ENVIRONMENT: "production" });
  const r = await caller(worker, prod)("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "turnstile_unconfigured");
  assert.equal(prod.CONSUMER_DB.count("accounts"), 0);
});

test("email sign-in caller: mock-pass is accepted, a wrong token is 403, mock in production is 503 with no challenge", async () => {
  const base = { TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) };
  const env = makeEnv(base);
  const call = caller(worker, env);
  const good = await call("POST", "/v1/auth/email/start", { body: { email: "someone@example.com", turnstile_token: "mock-pass:email_start" } });
  assert.equal(good.status, 202);
  const bad = await call("POST", "/v1/auth/email/start", { body: { email: "someone@example.com", turnstile_token: "mock-pass:guest_session" } });
  assert.equal(bad.status, 403);
  assert.equal(bad.json.error, "turnstile_failed");

  const prod = makeEnv({ ...base, ENVIRONMENT: "production" });
  const r = await caller(worker, prod)("POST", "/v1/auth/email/start", { body: { email: "someone@example.com", turnstile_token: "mock-pass" } });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "turnstile_unconfigured");
  assert.equal(prod.CONSUMER_DB.count("email_challenges"), 0);
});
