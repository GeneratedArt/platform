// Review of main at cdfdd3a6, reported on #359: the documented Workers KV rule (1 write per second to one key,
// more throws) on the public callers of checkRateLimit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { captureLogs, makeEnv } from "../../helpers/env.mjs";
import { KVShim } from "../../helpers/d1.mjs";
import { caller } from "../../helpers/app.mjs";
import { commerceDb, loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
class RealKv extends KVShim {
  last = new Map();
  async put(k, v, o) { const t = Date.now(); if (t - (this.last.get(k) ?? 0) < 1000) throw new Error("KV PUT failed: 429 Too Many Requests"); this.last.set(k, t); return super.put(k, v, o); }
}
for (const path of ["/v1/catalog", "/v1/explore"]) test(`#359: two GET ${path} from one IP within a second both answer`, async () => {
  const env = makeEnv({ CONSUMER_DB: commerceDb(), RATE_LIMIT: new RealKv() });
  const call = caller(W.default, env);
  const go = () => captureLogs(() => call("GET", path, { origin: null })).then((r) => r.result);
  const a = await go(), b = await go();
  console.log(path, a.status, b.status, b.text.slice(0, 80));
  assert.equal(b.status, a.status);
});
