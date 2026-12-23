// Review of #346: the late-parcel mail after a reprint, through operator routes only (close_job, reprint), as the runbook says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { captureLogs } from "../../helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
let k = 0;
const ops = (t, action, params = {}) => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "review synthetic reason", idempotency_key: `rev2-${++k}-0123456789`, operator: "op-1", params } }));
test("#346: close_job, reprint, shipped, late: the delivery check is sent", async () => {
  const sup = new W.MockSupplier(); W.resetMockSupplier(sup); W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(async () => ({ ok: true, id: "m" }));
  const t = await paidOrder({ env: { OPS_ACTION_TOKEN: TOKEN, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  assert.equal((await ops(t, "close_job")).status, 200);
  const r = await ops(t, "reprint"); assert.equal(r.status, 200, r.text);
  const j = t.db.q("SELECT id FROM production_jobs WHERE seq = 2")[0];
  const at = Math.floor(Date.now() / 1000) + 7200, P = { order_id: t.orderId, job_id: j.id };
  await quiet(() => W.tick(t.env, P, at));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", j.id)[0].s, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(t.env, P, at + 60));
  const row = () => t.db.q("SELECT * FROM notifications WHERE kind = 'order_delivery_check'")[0];
  await quiet(() => W.drainOutbox(t.env, row().send_after + 1));
  console.log("shipments", t.db.q("SELECT COUNT(*) n FROM shipments")[0].n, "order", t.db.q("SELECT status s FROM orders")[0].s, "row", row().state, row().last_error);
  assert.equal(row().state, "sent");
});
