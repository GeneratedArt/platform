// checkRateLimit never asks KV for a TTL below its 60 s minimum, and a
// short window still resets on the window, not on the TTL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule, loadWorker, caller } from "./helpers/app.mjs";
import { captureLogs, makeEnv } from "./helpers/env.mjs";
import { KVShim } from "./helpers/d1.mjs";
import { insideWindow } from "./helpers/clock.mjs";

const R = await loadModule("src/lib/rateLimit.ts", "rateLimit");

function strictKv() {
  const m = new Map();
  const puts = [];
  return {
    puts,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, o = {}) {
      // Workers KV: "Invalid expiration_ttl of N. Expiration TTL must be at least 60."
      if (o.expirationTtl !== undefined && o.expirationTtl < 60) throw new Error(`KV PUT failed: 400 Invalid expiration_ttl of ${o.expirationTtl}. Expiration TTL must be at least 60.`);
      puts.push(o.expirationTtl);
      m.set(k, v);
    },
  };
}

test("a 5 s window writes a TTL KV accepts", () => insideWindow(async () => {
  const kv = strictKv();
  const r = await R.checkRateLimit(kv, { key: "order_refresh:ord_x", limit: 1, windowSeconds: 5 });
  assert.equal(r.ok, true);
  assert.deepEqual(kv.puts, [60]);
  const again = await R.checkRateLimit(kv, { key: "order_refresh:ord_x", limit: 1, windowSeconds: 5 });
  assert.equal(again.ok, false, "second call inside the window is limited");
  assert.ok(again.resetAt - Math.floor(Date.now() / 1000) <= 5, "reset is the window, not the TTL");
}));

test("windows of 60 s and more keep their own TTL", async () => {
  const kv = strictKv();
  await R.checkRateLimit(kv, { key: "a", limit: 5, windowSeconds: 60 });
  await R.checkRateLimit(kv, { key: "b", limit: 5, windowSeconds: 3600 });
  assert.deepEqual(kv.puts, [60, 3600]);
  assert.equal(R.KV_MIN_TTL_S, 60);
});

// Workers KV throws on a second write to one key within a second, and in an outage (#359).
const down = async () => { throw new Error("KV PUT failed: 429 Too Many Requests"); };
const opts = { key: "verify:203.0.113.77", limit: 2, windowSeconds: 60 };

for (const [what, broken] of [["write", { get: async () => null, put: down }], ["read", { get: down, put: async () => {} }]]) {
  test(`a failed KV ${what} refuses for a second by default, and lets the request through when asked to`, async () => {
    const now = Math.floor(Date.now() / 1000);
    const { result: r, lines } = await captureLogs(() => R.checkRateLimit(broken, opts));
    assert.equal(r.ok, false);
    assert.ok(r.resetAt > now && r.resetAt <= now + 2, "try again soon, not at the end of the window");
    assert.match(JSON.stringify(lines), /rate_limit_store/);
    assert.doesNotMatch(JSON.stringify(lines), /203\.0\.113/, "the address in the key is not logged");
    const { result: a } = await captureLogs(() => R.checkRateLimit(broken, { ...opts, onStoreError: "allow" }));
    assert.equal(a.ok, true);
  });
}

test("allow does not lift the limit: a full window refuses, also while writes fail", async () => {
  const r = await R.checkRateLimit({ get: async () => "2", put: down }, { ...opts, onStoreError: "allow" });
  assert.equal(r.ok, false);
});

test("email sign-in while KV writes fail: 429, no 500, no code made or sent", async () => {
  const kv = new KVShim(); kv.put = down;
  const env = makeEnv({ RATE_LIMIT: kv, TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });
  const call = caller(await loadWorker(), env);
  const { result: r } = await captureLogs(() => call("POST", "/v1/auth/email/start", { body: { email: "a@example.com", turnstile_token: "mock-pass" } }));
  assert.equal(r.status, 429, r.text);
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM email_challenges").get().n, 0);
});
