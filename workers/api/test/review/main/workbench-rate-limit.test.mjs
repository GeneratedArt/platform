// Review of #359. Workers KV allows 1 write per second to one key; more throws "KV PUT failed: 429 Too Many Requests"
// (developers.cloudflare.com/kv/api/write-key-value-pairs/). This shim adds only that documented rule.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { captureLogs, makeEnv, seedMember } from "../../helpers/env.mjs";
import { KVShim } from "../../helpers/d1.mjs";
import { caller } from "../../helpers/app.mjs";
import { commerceDb, loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "../../helpers/access.mjs";
import { grantRoleSql } from "../../../scripts/grant_role.mjs";
const W = await loadCommerceWorker();
after(installAccessFetch());
class RealKv extends KVShim {
  last = new Map();
  async put(k, v, o) {
    const t = Date.now();
    if (t - (this.last.get(k) ?? 0) < 1000) throw new Error("KV PUT failed: 429 Too Many Requests");
    this.last.set(k, t);
    return super.put(k, v, o);
  }
}
const setup = (kv) => {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, RATE_LIMIT: kv, ...ACCESS_ENV });
  seedMember(db, "admin@example.test");
  db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "test suite admin" }));
  const call = caller(W.default, env);
  return (p) => captureLogs(() => call("GET", p, { headers: asOperator("admin@example.test"), origin: null })).then((r) => r.result);
};
test("#359: opening /admin/orders/: /v1/admin/me, then the queue, as client/admin.ts does", async () => {
  const get = setup(new RealKv());
  assert.equal((await get("/v1/admin/me")).status, 200);
  const q = await get("/v1/admin/orders?queue=needs_attention&limit=50");
  assert.equal(q.status, 200, q.text);
});
test("#359: KV writes failing (an outage, or the daily write quota): the workbench still answers", async () => {
  const kv = new KVShim(); kv.put = async () => { throw new Error("KV PUT failed: 500"); };
  const r = await setup(kv)("/v1/admin/orders");
  assert.equal(r.status, 200, r.text);
});
