// Review of main at cdfdd3a6: each test states the CORRECT outcome, so a
// failure is a reproduced problem. Fake payments, mock supplier, synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureLogs } from "../../helpers/env.mjs";
import { paidOrder, loadCommerceWorker, MASTER_BYTES } from "../../fixtures/commerce/builders.mjs";
import { deliver } from "../../fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
const dir = mkdtempSync(join(tmpdir(), "ga-review-"));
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
const job = (t) => t.db.q("SELECT j.*, f.hold_until FROM production_jobs j LEFT JOIN job_fulfilment f ON f.job_id = j.id WHERE j.order_id = ? ORDER BY j.seq DESC LIMIT 1", t.orderId)[0];
const refunds = (t) => t.db.q("SELECT state, amount_minor, failure_code, requested_by FROM refunds WHERE order_id = ? ORDER BY created_at, id", t.orderId);
const tick = (t, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job(t).id }, at).catch((e) => e));
const sweep = (t, at) => quiet(() => W.runSweeper(t.env, at ? { now: at } : {}));
const live = () => [...sup.orders.values()].filter((o) => !o.cancelled).length;
const paidBack = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);
const text = (lines) => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
const inFailedQueue = (t) => t.db.q(`SELECT 1 x FROM orders o WHERE o.id = ? AND (o.status = 'refund_failed' OR EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.state = 'failed'
  AND NOT (o.status = 'refunded' AND r.payment_intent_id IS o.payment_intent_id)
  AND NOT EXISTS (SELECT 1 FROM refunds x WHERE x.payment_intent_id = r.payment_intent_id AND x.id <> r.id AND x.created_at >= r.created_at AND x.state IN ('created', 'pending', 'succeeded'))))`, t.orderId).length > 0;

let files = 0;
const bookmark = (t) => { const f = join(dir, `${++files}.db`); t.db.raw.exec(`VACUUM INTO '${f}'`); return f; };
const restore = (t, f) => { t.db.raw = new DatabaseSync(f); t.db.raw.exec("PRAGMA foreign_keys = ON"); };
function engine(states = {}) {
  const ran = new Map(Object.entries(states));
  return { ran, restarts: 0,
    async create({ id }) { if (ran.has(id)) throw new Error("instance already exists"); ran.set(id, "running"); },
    async get(id) { const me = this; return { status: async () => ({ status: ran.get(id) }), restart: async () => { me.restarts++; ran.set(id, "running"); }, sendEvent: async () => {} }; } };
}
async function restoredAndReclaimed() {
  const t = await paidOrder({ deliver: false, env: { ...ENV, ORDER_WORKFLOW: engine() } });
  await t.bucket.put(t.db.q("SELECT ordered_master_key k FROM order_snapshots")[0].k, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  t.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 600");
  const mark = bookmark(t);
  await quiet(() => t.deliverWebhook());
  await tick(t, job(t).hold_until + 1);
  for (const k of t.env.ORDER_WORKFLOW.ran.keys()) t.env.ORDER_WORKFLOW.ran.set(k, "complete");
  assert.equal(live(), 1);
  restore(t, mark);
  await sweep(t); // claims again: paid_at = now, so a new 45-minute hold
  assert.equal(order(t).status === "paid" || order(t).status === "in_hold", true);
  return t;
}

test("#80: restore to before the payment, print already at the supplier; the buyer cancels in the new hold", async () => {
  const t = await restoredAndReclaimed();
  const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": "rv-a-0123456789abcdef" }, body: {} }));
  console.log("observed", r.status, JSON.stringify(r.json), { live: live(), paidBack: paidBack(), lookups: sup.count("findOrdersByReference"), cancels: sup.count("cancelOrder"), order: order(t).status, job: job(t).state });
  assert.ok(!(live() === 1 && paidBack() === order(t).captured_minor), "refunded in full while a live supplier order exists");
});

test("#80: the ledger match reports a refunded order whose print is live at the supplier", async () => {
  const t = await restoredAndReclaimed();
  await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv-b-0123456789abcdef"));
  const now = Math.floor(Date.now() / 1000) + 3600;
  await quiet(() => W.runLedgerMatch(t.env, { now, start: true }));
  const m = t.db.q("SELECT kind FROM ledger_mismatches").map((x) => x.kind);
  console.log("observed", { run: t.db.q("SELECT state, supplier_objects, supplier_reverse FROM ledger_runs"), live: live(), job: job(t).state, sid: job(t).supplier_order_id, m });
  assert.ok(m.length > 0, "no mismatch at all");
});

test("#64: create not answered (job submitting), full refund from the dashboard, then the sweeper", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  const h = job(t).hold_until;
  await tick(t, h + 1);
  assert.deepEqual([order(t).status, job(t).state, live()], ["submitting", "submitting", 0]);
  const d = pay.dashboardRefund(order(t).payment_intent_id, order(t).captured_minor);
  await quiet(() => deliver(t, "refund.created", d.id));
  assert.equal(refunds(t)[0].state, "succeeded");
  t.env.FAULT_INJECT = undefined;
  await sweep(t, h + 1200);
  console.log("observed", { live: live(), refunded: order(t).refunded_minor, captured: order(t).captured_minor, order: order(t).status, job: job(t).state });
  assert.equal(live(), 0, "printed after a full refund");
});

test("#64: create not answered (job submitting), a dispute opens, then the sweeper", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  const h = job(t).hold_until;
  await tick(t, h + 1);
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  assert.equal(order(t).status, "disputed");
  t.env.FAULT_INJECT = undefined;
  await sweep(t, h + 1200);
  const opened = live();
  pay.setDispute(d.id, "lost");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  console.log("observed", { liveWhileOpen: opened, afterLost: live(), order: order(t).status, outcome: order(t).dispute_outcome, job: job(t).state });
  assert.equal(opened, 0, "a new print was ordered while the bank held the money");
});

test("#61: a partial refund this database does not know, then the buyer cancels: the rest is refunded, or somebody is told", async () => {
  const t = await paidOrder({ env: ENV });
  const mails = [];
  W.registerOrderMailer(async (m) => { mails.push(m); return { ok: true }; });
  const cap = order(t).captured_minor;
  pay.dashboardRefund(order(t).payment_intent_id, 100);
  const { result: r } = await captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": "rv-e-0123456789abcdef" }, body: {} }));
  for (let i = 0; i < 3; i++) await quiet(async () => { await W.settleOpenCancellations(t.env); await W.sweepFailedJobs(t.env); await W.runSweeper(t.env, { now: Math.floor(Date.now() / 1000) + 90000 * (i + 1) }); });
  console.log("observed", JSON.stringify({ http: r.json, mailRefund: mails.filter((m) => m.template === "order_cancelled").map((m) => m.params.refund_minor), captured: cap, paidBack: paidBack(), order: order(t).status, refunds: refunds(t), queue: inFailedQueue(t) }));
  assert.ok(paidBack() === cap || inFailedQueue(t), "buyer told of a full refund, only 100 paid, and no queue shows it");
});

test("#61: a refund the bank sends back after it succeeded", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv-f-0123456789abcdef"))).outcome, "cancelled");
  const id = t.db.q("SELECT provider_refund_id p FROM refunds")[0].p;
  pay.setRefund(id, "succeeded");
  await quiet(() => deliver(t, "refund.updated", id));
  assert.equal(order(t).status, "refunded");
  pay.setRefund(id, "failed", "expired_or_canceled_card");
  const { lines } = await captureLogs(() => deliver(t, "refund.failed", id));
  const told = /refund_failed|alert_/.test(text(lines).replace(/"type":"refund\.failed"/g, ""));
  console.log("observed", { order: order(t).status, refund: refunds(t), queue: inFailedQueue(t), told, event: t.db.q("SELECT type, outcome FROM webhook_events ORDER BY received_at DESC, event_id DESC") });
  assert.ok(told || inFailedQueue(t), "money came back to us, order still says refunded, nobody told");
});

test("#80: queued job, start never recorded, its instance errored: the sweeper brings it back", async () => {
  const t = await paidOrder({ env: { ...ENV, ORDER_WORKFLOW: engine() } });
  const e = t.env.ORDER_WORKFLOW;
  t.db.raw.exec("UPDATE job_fulfilment SET workflow_started_at = NULL");
  for (const k of e.ran.keys()) e.ran.set(k, "errored");
  const out = [];
  for (let i = 1; i <= 5; i++) { const r = await sweep(t, job(t).hold_until + 900 * i); out.push(r.unstarted); }
  console.log("observed", JSON.stringify({ out, restarts: e.restarts, instances: [...e.ran], job: job(t).state, order: order(t).status, alerts: W.mockAlerts.map((a) => a.summary) }));
  assert.ok(e.restarts > 0 || W.mockAlerts.length > 0, "reported as repaired, never restarted, no alert");
});

test("#61: the supplier cancels the print during a dispute that is then won", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, job(t).hold_until + 1);
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  sup.flag(job(t).supplier_order_id, { cancelled: true });
  await tick(t, job(t).hold_until + 60);
  pay.setDispute(d.id, "won");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  await quiet(() => W.sweepFailedJobs(t.env));
  const rid = t.db.q("SELECT provider_refund_id p FROM refunds")[0]?.p;
  if (rid) { pay.setRefund(rid, "succeeded"); await quiet(() => deliver(t, "refund.updated", rid)); }
  console.log("observed", { order: order(t).status, job: job(t).state, refunded: order(t).refunded_minor, captured: order(t).captured_minor });
  assert.notEqual(order(t).status, "in_production", "failed job, money returned, order shown in production for good");
});

test("#61: a cancel pending when a dispute is lost: the row closes", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, job(t).hold_until + 1);
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv-i-0123456789abcdef"))).outcome, "cancel_pending");
  delete sup.script.cancelOrder;
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  pay.setDispute(d.id, "lost");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  let failed = 0;
  for (let i = 0; i < 4; i++) { const { lines } = await captureLogs(() => W.settleOpenCancellations(t.env)); failed += /cancel_settle_failed/.test(text(lines)) ? 1 : 0; }
  console.log("observed", { failed, cx: t.db.q("SELECT state FROM order_cancellations")[0].state, order: order(t).status, job: job(t).state, live: live() });
  assert.equal(failed, 0, "errors on every 5-minute pass, for good");
});

test("#61: a confirmed cancel with nothing left to refund leaves the settle queue, so the next order is served", async () => {
  const a = await paidOrder({ env: ENV });
  await tick(a, job(a).hold_until + 1);
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable"); };
  await quiet(() => W.requestCancel(a.env, a.orderId, "customer", "rv-j-0123456789abcdef"));
  delete sup.script.cancelOrder;
  const d = pay.dashboardRefund(order(a).payment_intent_id, order(a).captured_minor);
  await quiet(() => deliver(a, "refund.created", d.id));
  await quiet(() => W.settleOpenCancellations(a.env)); // confirmed, nothing to refund
  const again = [];
  for (let i = 1; i <= 3; i++) again.push(await quiet(() => W.settleOpenCancellations(a.env, Math.floor(Date.now() / 1000) + 300 * i)));
  console.log("observed", { again, cx: a.db.q("SELECT state, refund_id, mail_state, updated_at FROM order_cancellations"), order: order(a).status, refunded: order(a).refunded_minor });
  assert.deepEqual(again, [0, 0, 0], "picked on every pass, for good; the pass reads the 20 oldest rows only");
});

const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
let opn = 0;
const ops = (t, action, params) =>
  quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "review (synthetic)", operator: "ops-test", idempotency_key: `rv-ops-${++opn}-12345678`, ...(params ? { params } : {}) } }));

test("#61: a partial refund still waiting for the provider, then a full refund in the dashboard during the hold: not printed", async () => {
  const t = await paidOrder({ env: { ...ENV, OPS_ACTION_TOKEN: TOKEN } });
  pay.script.createRefund = () => { throw new W.PaymentError("unavailable", "down", 503); };
  await ops(t, "refund", { amount_minor: 100 });
  delete pay.script.createRefund;
  const d = pay.dashboardRefund(order(t).payment_intent_id, order(t).captured_minor);
  await quiet(() => deliver(t, "refund.created", d.id));
  assert.equal(live(), 0);
  await tick(t, job(t).hold_until + 1);
  console.log("observed", { live: live(), paidBack: paidBack(), captured: order(t).captured_minor, refunds: refunds(t), order: order(t).status, job: job(t).state });
  assert.equal(live(), 0, "printed after the provider returned all the money");
});

test("#61: an operator refund that stops as unrecorded_provider_refund is not reported as requested", async () => {
  const t = await paidOrder({ env: { ...ENV, OPS_ACTION_TOKEN: TOKEN } });
  pay.dashboardRefund(order(t).payment_intent_id, 50);
  const r = await ops(t, "refund", { amount_minor: 300 });
  console.log("observed", JSON.stringify({ http: r.status, body: r.json, refunds: refunds(t), queue: inFailedQueue(t), paidBack: paidBack() }));
  assert.ok(r.json.result !== "refund_requested" || inFailedQueue(t), "operator told it was requested; the row failed and no queue shows it");
});

test("#80: control: the same restore with the hold over asks the supplier before refunding", async () => {
  const t = await restoredAndReclaimed();
  t.db.raw.exec("UPDATE job_fulfilment SET hold_until = hold_until - 90000");
  await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv-m-0123456789abcdef"));
  assert.equal(sup.count("cancelOrder"), 1);
  assert.equal(live(), 0);
});

test("#64: control: the same dispute on a job still queued holds the print", async () => {
  const t = await paidOrder({ env: ENV });
  const h = job(t).hold_until;
  const d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  await sweep(t, h + 1200);
  await tick(t, h + 1300);
  assert.equal(live(), 0);
});

test("#64: tokens revoked while a create is unanswered: the resumed create sends a file address that works", async () => {
  const t = await paidOrder({ env: { ...ENV, FAULT_INJECT: "supplier_create_timeout" } });
  const h = job(t).hold_until;
  await tick(t, h + 1);
  t.db.raw.exec("UPDATE supplier_jobs SET token_version = 2");
  t.env.FAULT_INJECT = undefined;
  await sweep(t, h + 1200);
  const url = [...sup.orders.values()][0].payload.asset_url;
  const r = await quiet(() => t.call("GET", new URL(url).pathname, { origin: null }));
  console.log("observed", { status: r.status, live: live(), job: job(t).state });
  assert.equal(r.status, 200, "the supplier cannot fetch the print file");
});
