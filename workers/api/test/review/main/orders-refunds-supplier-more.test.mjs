// Review of main at cdfdd3a6. Each test states the CORRECT outcome; a failure reproduces the problem by another
// route than orders-refunds-supplier.test.mjs. Synthetic data, fake payments, mock supplier.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureLogs, seedMember } from "../../helpers/env.mjs";
import { paidOrder, loadCommerceWorker, MASTER_BYTES } from "../../fixtures/commerce/builders.mjs";
import { deliver } from "../../fixtures/payments/events.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "../../helpers/access.mjs";
import { grantRoleSql } from "../../../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
const undo = installAccessFetch();
const dir = mkdtempSync(join(tmpdir(), "ga-review-"));
after(() => { undo(); rmSync(dir, { recursive: true, force: true }); });
let sup, pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const quiet = async (f) => (await captureLogs(f)).result;
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const job = (t) => t.db.q("SELECT j.*, f.hold_until, f.workflow_started_at FROM production_jobs j LEFT JOIN job_fulfilment f ON f.job_id = j.id WHERE j.order_id = ? ORDER BY j.seq DESC LIMIT 1", t.orderId)[0];
const refunds = (t) => t.db.q("SELECT state, amount_minor, failure_code FROM refunds WHERE order_id = ? ORDER BY created_at, rowid", t.orderId);
const live = () => [...sup.orders.values()].filter((o) => !o.cancelled).length;
const paidBack = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);
async function admin(over = {}) {
  const t = await paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1", ...over } });
  seedMember(t.db, "admin@example.test");
  t.db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "synthetic admin" }));
  let n = 0;
  t.act = (body) => quiet(async () => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: await asOperator("admin@example.test"), body: { reason: "second review (synthetic)", idempotency_key: `rv2-${++n}-0123456789abcdef`, ...body } }));
  t.queue = async (q) => (await quiet(async () => t.call("GET", `/v1/admin/orders?queue=${q}`, { headers: await asOperator("admin@example.test"), origin: null })));
  return t;
}
// Workflow engine: real runOrderWorkflow; retries a failed step up to its limit; onRetry fires between attempts.
const engine = (onRetry) => ({
  async do(name, a, b) {
    const f = b ?? a, limit = b ? a.retries?.limit ?? 0 : 0;
    for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= limit) throw e; await onRetry(name, i); } }
  },
  async sleep() {}, async sleepUntil() {}, async waitForEvent() { throw new Error("stop"); },
});
class Stop extends Error {}
async function runFlowUntilSubmitted(t, onRetry) {
  t.db.raw.exec("UPDATE job_fulfilment SET hold_until = hold_until - 3600");
  const e = engine(onRetry);
  const inner = e.do.bind(e);
  e.do = async (name, a, b) => { if (name.startsWith("refresh")) throw new Stop("submitted"); return inner(name, a, b); };
  await quiet(() => W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, e).catch(() => {}));
}
// The supplier never receives the first create; 10 min lease aged by moving submitting_at back.
const failFirstCreate = () => { let n = 0; const real = sup.createOrder.bind(sup); sup.createOrder = (p, o) => (n++ === 0 ? Promise.reject(new W.SupplierError("unavailable")) : real(p, o)); };

test("#64: create not answered, full refund from the dashboard, then the workflow's own retry: not printed", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  failFirstCreate();
  await runFlowUntilSubmitted(t, async (name) => {
    assert.equal(name, "submit"); assert.equal(live(), 0); assert.equal(job(t).state, "submitting");
    if (!refunds(t).length) { const d = pay.dashboardRefund(order(t).payment_intent_id, order(t).captured_minor); await deliver(t, "refund.created", d.id); }
    t.db.raw.exec("UPDATE supplier_jobs SET submitting_at = submitting_at - 300");
  });
  console.log("observed", { live: live(), refunded: order(t).refunded_minor, captured: order(t).captured_minor, order: order(t).status, job: job(t).state });
  assert.equal(live(), 0);
});

test("#64: create not answered, a dispute opens, then the workflow's own retry: not printed", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  failFirstCreate();
  let d;
  await runFlowUntilSubmitted(t, async () => {
    if (!d) { d = pay.dispute(order(t).payment_intent_id, { amountMinor: order(t).captured_minor }); await deliver(t, "charge.dispute.created", d.id); }
    assert.equal(live(), 0);
    t.db.raw.exec("UPDATE supplier_jobs SET submitting_at = submitting_at - 300");
  });
  const x = { live: live(), order: order(t).status, job: job(t).state };
  const cancel = await quiet(() => W.requestCancel(t.env, t.orderId, "ops", "rv2-ord3-0123456789abcdef"));
  console.log("observed", x, "operator cancel:", cancel);
  assert.equal(x.live, 0);
});

test("#61: after the bank return an operator can pay again, or the row says failed", async () => {
  const t = await admin();
  await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv2-ord4-0123456789abcdef"));
  const id = t.db.q("SELECT provider_refund_id p FROM refunds")[0].p;
  pay.setRefund(id, "succeeded"); await quiet(() => deliver(t, "refund.updated", id));
  pay.setRefund(id, "failed", "lost_or_stolen_card"); await quiet(() => deliver(t, "refund.failed", id));
  const r = await t.act({ action: "refund" });
  const q = await t.queue("refund_failed");
  console.log("observed", { row: refunds(t), order: order(t).status, operatorRefund: [r.status, r.text.slice(0, 160)], queue: q.json.items?.length });
  assert.ok(r.status === 200 || q.json.items?.length > 0);
});

test("#61: a cancel that paid back only a part is in a workbench queue", async () => {
  const t = await admin();
  pay.dashboardRefund(order(t).payment_intent_id, 100);
  const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": "rv2-ord5-0123456789abcdef" }, body: {} }));
  const q = {}; for (const k of ["refund_failed", "needs_attention", "stuck", "disputed", "issues"]) q[k] = (await t.queue(k)).json.items.length;
  const v = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie }));
  console.log("observed", JSON.stringify({ http: r.json, paidBack: paidBack(), order: order(t).status, q, buyerView: { status: v.json.order?.status, refunds: v.json.refunds ?? v.json.order?.refunds }, alerts: W.mockAlerts.length }));
  const op = await t.act({ action: "refund" });
  console.log("observed operator remainder", op.status, op.text.slice(0, 200), paidBack());
  assert.ok(Object.values(q).some((n) => n > 0), "no work queue shows an order that owes 1245");
});

test("#80: after a restore, a queued job whose old workflow instance errored is started again", async () => {
  const ran = new Map(); let restarts = 0;
  const wf = { async create({ id }) { if (ran.has(id)) throw new Error("instance.already_exists: Provided id already exists"); ran.set(id, "running"); },
    async get(id) { return { status: async () => ({ status: ran.get(id) }), restart: async () => { restarts++; ran.set(id, "running"); }, sendEvent: async () => {} }; } };
  const t = await paidOrder({ deliver: false, env: { ALERT_MOCK: "1", ORDER_WORKFLOW: wf } });
  await t.bucket.put(t.db.q("SELECT ordered_master_key k FROM order_snapshots")[0].k, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  t.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 600");
  const f = join(dir, "r.db"); t.db.raw.exec(`VACUUM INTO '${f}'`);
  await quiet(() => t.deliverWebhook());
  for (const k of ran.keys()) ran.set(k, "errored");
  t.db.raw = new DatabaseSync(f); t.db.raw.exec("PRAGMA foreign_keys = ON");
  const out = [];
  for (let i = 0; i < 6; i++) out.push((await quiet(() => W.runSweeper(t.env, i ? { now: job(t).hold_until + 700 * i } : {}))).unstarted);
  console.log("observed", JSON.stringify({ out, restarts, job: job(t).state, started: job(t).workflow_started_at, order: order(t).status, sweeperAlerts: W.mockAlerts.map((a) => a.summary) }));
  assert.ok(restarts > 0);
});

test("#61: the admin route does not answer refund_requested for a refund that was stopped", async () => {
  const t = await admin();
  pay.dashboardRefund(order(t).payment_intent_id, 50);
  const r = await t.act({ action: "refund", params: { amount_minor: 300 } });
  const a = t.db.q("SELECT outcome, after_json FROM audit_log WHERE target_kind='order' ORDER BY at, rowid");
  console.log("observed", JSON.stringify({ http: r.status, body: r.json, refunds: refunds(t), audit: a, paidBack: paidBack(), queue: (await t.queue("refund_failed")).json.items.length }));
  assert.notEqual(r.json.result, "refund_requested");
});

test("#61: 20 confirmed cancels with nothing left to refund do not keep a newer cancel from being settled", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, job(t).hold_until + 1));
  sup.script.cancelOrder = () => { throw new W.SupplierError("unavailable"); };
  await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "rv2-ord12-0123456789abcdef"));
  delete sup.script.cancelOrder;
  const mk = async (n) => { // one confirmed row with no refund_id, as such a cancel leaves it, on another settled order (synthetic copy)
    const src = t.db.q("SELECT * FROM order_cancellations LIMIT 1")[0];
    const o = { ...order(t), id: `ord_${String(n).padStart(32, "0")}`, public_number: `SYN-${n}`, status: "awaiting_payment", version: 0, payment_intent_id: null, quote_id: `qt_syn_${n}`, client_idempotency_key: `k${n}` };
    const ins = (tbl, row) => t.db.raw.prepare(`INSERT INTO ${tbl} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
    t.db.raw.exec("PRAGMA foreign_keys = OFF");
    ins("orders", o);
    t.db.raw.exec("PRAGMA ignore_check_constraints = ON");
    t.db.raw.exec("DROP TRIGGER IF EXISTS orders_status_guard");
    t.db.raw.prepare("UPDATE orders SET status='cancelled', payment_intent_id=?, refunded_minor=captured_minor WHERE id=?").run(`pi_syn_${n}`, o.id);
    ins("refunds", { id: `rf_syn_${n}`, order_id: o.id, payment_intent_id: `pi_syn_${n}`, payment_captured_minor: 1345, amount_minor: 1345, currency: "EUR", reason: "ops", state: "succeeded", provider_refund_id: `re_syn_${n}`, idempotency_key: `refund:rf_syn_${n}`, requested_by: "provider_dashboard", created_at: 1, updated_at: 1 });
    ins("order_cancellations", { ...src, id: `cx_syn_${n}`, order_id: o.id, state: "confirmed", idempotency_key: `ks${n}`, mail_state: "sent", updated_at: src.updated_at - 100 });
  };
  const count = Number(process.env.REVIEW_ROWS ?? 20);
  for (let i = 1; i <= count; i++) await mk(i);
  const n = []; for (let i = 0; i < 5; i++) n.push(await quiet(() => W.settleOpenCancellations(t.env)));
  const cx = t.db.q("SELECT state FROM order_cancellations WHERE order_id = ?", t.orderId)[0].state;
  console.log("observed", { picked: n, pendingCancel: cx, live: live() });
  assert.equal(cx, "confirmed", "a pending cancel starved by rows that never leave the queue");
});
