// #79, #80: a database restored to before the payment, while the print of the
// lost history is already at the supplier. From the review of 23 December 2026.
// Fake payments, mock supplier, synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const dir = mkdtempSync(join(tmpdir(), "ga-restore-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let sup, pay;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const ENV = { ALERT_MOCK: "1", LEDGER_MATCH_ENABLED: "1" };
const quiet = async (f) => (await captureLogs(f)).result;
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT j.*, f.hold_until, f.workflow_started_at FROM production_jobs j LEFT JOIN job_fulfilment f ON f.job_id = j.id WHERE j.order_id = ?", t.orderId)[0];
const live = () => [...sup.orders.values()].filter((o) => !o.cancelled).length;
const paidBack = () => [...pay.refunds.values()].reduce((n, r) => n + r.amountMinor, 0);
const cancel = (t, key) => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": key }, body: {} }));
function engine() {
  const ran = new Map();
  return { ran, restarts: 0,
    async create({ id }) { if (ran.has(id)) throw new Error("instance.already_exists"); ran.set(id, "running"); },
    async get(id) { return { status: async () => ({ status: ran.get(id) }), restart: async () => { this.restarts++; ran.set(id, "running"); }, sendEvent: async () => {} }; } };
}
// Paid an hour ago and sent to print; then the database goes back to before
// the payment, and the sweeper claims the order again with a new hold.
async function restored() {
  const t = await paidOrder({ deliver: false, env: { ...ENV, ORDER_WORKFLOW: engine() } });
  await t.bucket.put(t.db.q("SELECT ordered_master_key k FROM order_snapshots")[0].k, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  t.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 3600; UPDATE orders SET created_at = created_at - 3600");
  const file = join(dir, `${t.orderId}.db`);
  t.db.raw.exec(`VACUUM INTO '${file}'`);
  await quiet(() => t.deliverWebhook());
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job(t).id }, job(t).hold_until + 1));
  for (const k of t.env.ORDER_WORKFLOW.ran.keys()) t.env.ORDER_WORKFLOW.ran.set(k, "complete");
  assert.equal(live(), 1);
  t.db.raw = new DatabaseSync(file);
  t.db.raw.exec("PRAGMA foreign_keys = ON");
  await quiet(() => W.runSweeper(t.env));
  assert.ok(job(t).hold_until > Math.floor(Date.now() / 1000), "a new hold runs");
  return t;
}

test("a cancel in the new hold asks the supplier: the lost print is cancelled there, then refunded", async () => {
  const t = await restored();
  const r = await cancel(t, "restore-a-0123456789abcdef");
  assert.equal(r.status, 200);
  assert.deepEqual([live(), sup.count("cancelOrder"), paidBack()], [0, 1, order(t).captured_minor]);
});

test("the supplier does not answer: the cancel waits, and nothing is refunded on a guess", async () => {
  const t = await restored();
  sup.script.findOrdersByReference = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await cancel(t, "restore-b-0123456789abcdef")).status, 202);
  assert.equal(paidBack(), 0);
  delete sup.script.findOrdersByReference;
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.deepEqual([live(), paidBack()], [0, order(t).captured_minor]);
});

test("a cancel right after an ordinary payment does not depend on the supplier", async () => {
  const t = await paidOrder({ env: ENV });
  sup.script.findOrdersByReference = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await cancel(t, "restore-c-0123456789abcdef")).status, 200);
  assert.equal(paidBack(), order(t).captured_minor);
});

test("the ledger match reports a live print whose job we cancelled", async () => {
  const t = await paidOrder({ env: ENV });
  await cancel(t, "restore-d-0123456789abcdef");
  assert.equal(job(t).state, "cancelled");
  const at = Math.floor(Date.now() / 1000) + 3600;
  await quiet(() => W.runLedgerMatch(t.env, { now: at, start: true }));
  const found = () => t.db.q("SELECT kind, order_id FROM ledger_mismatches WHERE provider = 'supplier' AND state = 'open'");
  assert.deepEqual(found(), []);
  sup.orders.set("lost", { id: "lost", reference: job(t).id, stage: "in_production", cancelled: false, has_issue: false, failure: null, shipments: [] });
  await quiet(() => W.runLedgerMatch(t.env, { now: at + 60, start: true }));
  assert.deepEqual(found().map((m) => ({ ...m })), [{ kind: "orphan_supplier_order", order_id: t.orderId }]);
});

for (const status of ["errored", "terminated"])
  test(`a queued job with no recorded start whose instance is ${status} is restarted once`, async () => {
    const t = await paidOrder({ env: { ...ENV, ORDER_WORKFLOW: engine() } });
    const e = t.env.ORDER_WORKFLOW;
    t.db.raw.exec("UPDATE job_fulfilment SET workflow_started_at = NULL");
    for (const k of e.ran.keys()) e.ran.set(k, status);
    for (let i = 1; i <= 3; i++) await quiet(() => W.runSweeper(t.env, { now: job(t).hold_until + 900 * i }));
    assert.equal(e.restarts, 1);
    assert.ok(job(t).workflow_started_at);
  });

test("an instance in a state we do not know is reported, not counted as repaired", async () => {
  const t = await paidOrder({ env: { ...ENV, ORDER_WORKFLOW: engine() } });
  const e = t.env.ORDER_WORKFLOW;
  t.db.raw.exec("UPDATE job_fulfilment SET workflow_started_at = NULL");
  for (const k of e.ran.keys()) e.ran.set(k, "unknown");
  const r = await quiet(() => W.runSweeper(t.env, { now: job(t).hold_until + 900 }));
  assert.deepEqual([r.unstarted.repaired, r.unstarted.alerts], [0, 1]);
  assert.ok(W.mockAlerts.some((a) => a.summary === "job_not_started"));
});
