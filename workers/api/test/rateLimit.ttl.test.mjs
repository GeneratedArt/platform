// checkRateLimit never asks KV for a TTL below its 60 s minimum, and a
// short window still resets on the window, not on the TTL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/app.mjs";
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
