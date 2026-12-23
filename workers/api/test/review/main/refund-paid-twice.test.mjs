// Review of main at cdfdd3a6: refunds switched off (or provider down), the operator follows the documented
// fallback and refunds in the provider dashboard. Asserts the buyer is paid once.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "../../helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "../../fixtures/commerce/builders.mjs";
import { deliver } from "../../fixtures/payments/events.mjs";
const W = await loadCommerceWorker();
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
const quiet = async (f) => (await captureLogs(f)).result;
let pay;
beforeEach(() => { W.resetMockSupplier(new W.MockSupplier()); W.resetFakePayments((pay = new W.FakePayments())); W.mockAlerts.length = 0; });
const ops = (t, amount) => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action: "refund", reason: "review (synthetic)", operator: "ops-test", idempotency_key: "rv2-extra-12345678", params: { amount_minor: amount } } }));
const paidBack = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);
const pi = (t) => t.db.q("SELECT payment_intent_id p FROM orders WHERE id = ?", t.orderId)[0].p;
const rows = (t) => t.db.q("SELECT state, amount_minor, requested_by, failure_code FROM refunds ORDER BY created_at, rowid");
const now = () => Math.floor(Date.now() / 1000);

test("#61: provider down, partial refund waits; operator refunds it in the dashboard; the sweeper must not pay it again", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1", OPS_ACTION_TOKEN: TOKEN } });
  pay.script.createRefund = () => { throw new W.PaymentError("unavailable", "down", 503); };
  const r = await ops(t, 100);
  delete pay.script.createRefund;
  const d = pay.dashboardRefund(pi(t), 100);
  await quiet(() => deliver(t, "refund.created", d.id));
  await quiet(() => W.runSweeper(t.env, { now: now() + 3700 }));
  console.log("observed", JSON.stringify({ ops: r.json, paidBack: paidBack(), rows: rows(t) }));
  assert.equal(paidBack(), 100);
});

test("#61: REFUNDS_ENABLED=0, dashboard refund as #61 says, flag back on within the hour", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1", OPS_ACTION_TOKEN: TOKEN, REFUNDS_ENABLED: "0" } });
  await ops(t, 100);
  const d = pay.dashboardRefund(pi(t), 100);
  await quiet(() => deliver(t, "refund.created", d.id));
  assert.equal(rows(t).length, 1);
  delete t.env.REFUNDS_ENABLED;
  await quiet(() => W.runSweeper(t.env, { now: now() + 300 }));
  await quiet(() => W.runSweeper(t.env, { now: now() + 3700 }));
  console.log("observed", JSON.stringify({ paidBack: paidBack(), rows: rows(t) }));
  assert.equal(paidBack(), 100);
});
