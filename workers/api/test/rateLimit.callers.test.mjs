// #216 (with #217): the two routes on main whose throttle window is shorter
// than Workers KV's 60 s minimum TTL, driven end to end against a KV that
// refuses such a TTL the way production does. The shared KVShim accepts any
// TTL, which is why the route suites stayed green while production answered
// 500. Synthetic data only: the real paid flow and the mock supplier.
//
//   order_refresh:{order}  5 s   GET  /v1/orders/:id?refresh=1   (/checkout/return/ pending)
//   scb_job:{job}          30 s  POST /v1/webhooks/supplier/:token
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { paidOrder } from "./fixtures/commerce/builders.mjs";

/** KV that answers like Workers KV for a TTL under 60 s. */
function strictKv(env) {
  const base = env.RATE_LIMIT;
  const ttls = [];
  env.RATE_LIMIT = {
    get: (...a) => base.get(...a),
    delete: (...a) => base.delete?.(...a),
    list: (...a) => base.list?.(...a),
    async put(k, v, o = {}) {
      if (o.expirationTtl !== undefined && o.expirationTtl < 60) {
        throw new Error(`KV PUT failed: 400 Invalid expiration_ttl of ${o.expirationTtl}. Expiration TTL must be at least 60.`);
      }
      ttls.push(o.expirationTtl);
      return base.put(k, v, o);
    },
  };
  return ttls;
}

test("the checkout return's refresh reads the paid session instead of answering 500 (#216)", async () => {
  // Paid at the provider, webhook not yet delivered: the return page's refresh is what settles it.
  const t = await paidOrder({ deliver: false });
  const ttls = strictKv(t.env);
  const r = await t.call("GET", `/v1/orders/${t.orderId}?refresh=1`, { cookie: t.cookie, origin: null });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.order.display_state, "paid");
  assert.ok(ttls.length && ttls.every((s) => s >= 60), `every TTL KV accepts: ${ttls}`);
  const again = await t.call("GET", `/v1/orders/${t.orderId}?refresh=1`, { cookie: t.cookie, origin: null });
  assert.equal(again.status, 200, "a second refresh inside the window is throttled, not an error");
});

test("a supplier callback re-fetches the job instead of answering 500 (#216, scb_job)", async () => {
  const t = await paidOrder();
  const ttls = strictKv(t.env);
  const { submitJob, mockSupplier } = t.W;
  const { supplier_order_id: so } = await submitJob(t.env, t.jobId);
  const path = new URL(mockSupplier().orders.get(so).payload.callback_url).pathname;
  const gets = mockSupplier().count("getOrder");
  // #245: pin the clock mid-window so the two calls never straddle a 30 s or 60 s window boundary.
  let now = (Math.floor(Date.now() / 60_000) + 1) * 60_000 + 15_000;
  mock.method(Date, "now", () => (now += 5));
  const r = await t.call("POST", path, { origin: null, body: "{}" });
  assert.equal(r.status, 200, r.text);
  assert.equal(mockSupplier().count("getOrder"), gets + 1, "the callback re-fetched");
  assert.ok(ttls.length && ttls.every((s) => s >= 60), `every TTL KV accepts: ${ttls}`);
  const again = await t.call("POST", path, { origin: null, body: "{}" });
  assert.equal(again.status, 200, "a second callback inside 30 s is throttled, not an error");
  assert.equal(mockSupplier().count("getOrder"), gets + 1);
  mock.restoreAll();
});
