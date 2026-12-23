// REL-504, REL-505 (#68, #84), from the review of #346. First job refused by the supplier (nothing ever printed), ops reprint ships, no delivery news.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
let sup, sent;
beforeEach(() => {
  sup = new W.MockSupplier(); W.resetMockSupplier(sup); W.resetFakePayments(new W.FakePayments());
  sent = []; W.registerOrderMailer(async (m) => { sent.push(m); return { ok: true, id: `m${sent.length}` }; });
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
let k = 0;
const ops = (t, action, params = {}) => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "review synthetic reason", idempotency_key: `rev-${++k}-0123456789`, operator: "op-1", params } }));
const hold = (t, id) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", id)[0].h;

test("the only print that ever shipped is late: the buyer gets the delivery check", async () => {
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  // ops closes the queued job (nothing reached the supplier), then reprints
  { const r = await ops(t, "close_job"); assert.equal(r.status, 200, r.text); }
  assert.equal(t.db.q("SELECT state s FROM production_jobs")[0].s, "cancelled");
  const j = await quiet(() => W.createReprintJob(t.env, t.orderId, "ops-reprint-0001"));
  const P = { order_id: t.orderId, job_id: j.id };
  const at = Math.floor(Date.now() / 1000) + 7200;
  await quiet(() => W.tick(t.env, P, at));
  const so = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", j.id)[0].s;
  assert.ok(so);
  sup.advance(so, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P, at + 60));
  const row = () => t.db.q("SELECT * FROM notifications WHERE kind = 'order_delivery_check'")[0];
  assert.ok(row(), "scheduled by the reprint's own shipment");
  await quiet(() => W.drainOutbox(t.env, row().send_after + 1));
  assert.deepEqual([row().state, row().last_error], ["sent", null]);
});

test("a reprint that was closed again: the page does not say it is being printed", async () => {
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1" } });
  const h = hold(t, t.jobId) + 1;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, h));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "delivered", { id: "shp_1", tracking_number: "FIRST-1" });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, h + 60));
  await quiet(() => W.createReprintJob(t.env, t.orderId, "ops-reprint-0001", Math.floor(Date.now() / 1000) + 2));
  { const r = await ops(t, "close_job"); assert.equal(r.status, 200, r.text); }
  const o = (await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null })).json.order;
  assert.notEqual(o.timeline.find((e) => e.key === "production")?.detail, "We are printing this one again for you.");
});

test("the delivery check of a print is dropped once a reprint is on its way; the reprint gets its own", async () => {
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  const h = hold(t, t.jobId) + 1, P = { order_id: t.orderId, job_id: t.jobId };
  await quiet(() => W.tick(t.env, P, h));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(t.env, P, h + 60));
  const est = t.db.q("SELECT estimated_delivery_at e FROM job_fulfilment")[0].e;
  const at = est + 3 * 86400;
  await quiet(() => W.tick(t.env, P, at)); // no carrier news: delivered by estimate
  assert.equal(t.db.q("SELECT status s FROM orders")[0].s, "delivered");
  const j = await quiet(() => W.createReprintJob(t.env, t.orderId, "ops-reprint-0001", at));
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: j.id }, at + 7200));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", j.id)[0].s, "shipped", { id: "shp_2" });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: j.id }, at + 7260));
  const rows = () => t.db.q("SELECT * FROM notifications WHERE kind = 'order_delivery_check' ORDER BY dedupe_key");
  for (const r of rows()) await quiet(() => W.drainOutbox(t.env, r.send_after + 1));
  assert.deepEqual(rows().map((r) => [r.dedupe_key, r.state, r.last_error]), [
    [`${t.orderId}:order_delivery_check`, "suppressed", "reprinted"],
    [`${t.orderId}:order_delivery_check:2`, "sent", null],
  ]);
});
