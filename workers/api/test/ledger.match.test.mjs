// REL-407b (#79): daily ledger match against fake payments and the mock
// supplier. Read-only proof, dedupe, resume, clearing, stale alert.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
const restore = installAccessFetch();
after(restore);
let sup, pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const ENV = { LEDGER_MATCH_ENABLED: "1", ALERT_MOCK: "1", ANALYTICS_MOCK: "1", ...ACCESS_ENV };
const later = () => Math.floor(Date.now() / 1000) + 3600; // window end past every fake object
const mm = (t, kind) => t.db.q("SELECT * FROM ledger_mismatches" + (kind ? " WHERE kind = ?" : ""), ...(kind ? [kind] : []));
const run = (t, opts = {}) => quiet(() => W.runLedgerMatch(t.env, { start: true, now: later(), ...opts }));

// A paid order whose job reached the supplier (submitted).
async function submittedOrder() {
  const t = await paidOrder({ env: ENV });
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1));
  assert.equal(t.db.q("SELECT state FROM production_jobs WHERE id = ?", t.jobId)[0].state, "submitted");
  return t;
}
const snapshot = (t) => JSON.stringify(["orders", "refunds", "production_jobs"].map((x) => t.db.q(`SELECT * FROM ${x} ORDER BY rowid`)));
const MUTATING_PAY = ["createCheckoutSession", "expireSession", "createRefund"];
const MUTATING_SUP = ["createOrder", "cancelOrder"];
const mutations = () => MUTATING_PAY.reduce((s, op) => s + pay.count(op), 0) + MUTATING_SUP.reduce((s, op) => s + sup.count(op), 0);

test("agreeing state: a submitted order and a partly refunded one → run ok, zero mismatches", async () => {
  const t = await submittedOrder();
  await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  const r = await run(t);
  assert.equal(r.state, "ok", JSON.stringify(r));
  assert.deepEqual(mm(t), []);
  const row = t.db.q("SELECT * FROM ledger_runs")[0];
  assert.equal(row.state, "ok");
  assert.ok(row.payment_objects >= 2, "payment and refund listed");
  assert.equal(row.supplier_reverse, "ok");
});

test("orphan charge: one critical row and one alert; a second run keeps one row with a later last_seen_at", async () => {
  const t = await submittedOrder();
  pay.orphanCharge(4200);
  const r1 = await run(t);
  assert.equal(r1.opened, 1);
  const [m] = mm(t, "orphan_charge");
  assert.equal(m.severity, "critical");
  assert.equal(W.mockAlerts.filter((a) => a.key === "ledger_mismatch:orphan_charge").length, 1);
  await run(t, { now: later() + 60 });
  const rows = mm(t, "orphan_charge");
  assert.equal(rows.length, 1);
  assert.ok(rows[0].last_seen_at > m.last_seen_at);
});

test("refund and dispute kinds: refund_state_mismatch, orphan_refund, dispute_unflagged", async () => {
  const t = await submittedOrder();
  const row = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  // D1 says pending; the provider later failed it.
  pay.setRefund(row.provider_refund_id, "failed", "lost_or_stolen_card");
  const pi = t.db.q("SELECT payment_intent_id FROM orders WHERE id = ?", t.orderId)[0].payment_intent_id;
  pay.dashboardRefund(pi, 50);
  pay.dispute(pi);
  await run(t);
  assert.equal(mm(t, "refund_state_mismatch").length, 1);
  assert.equal(mm(t, "orphan_refund").length, 1);
  assert.equal(mm(t, "dispute_unflagged").length, 1);
  assert.equal(mm(t, "dispute_unflagged")[0].order_id, t.orderId);
});

test("supplier kinds: duplicate, orphan and missing supplier orders", async () => {
  const a = await submittedOrder();
  sup.injectOrder(a.jobId); // a second order carrying the same job reference
  sup.injectOrder("job_not_ours_0000000000000000");
  await run(a);
  assert.equal(mm(a, "duplicate_supplier_order").length, 1);
  assert.equal(mm(a, "orphan_supplier_order").length, 1);

  const b = await submittedOrder();
  const soid = b.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", b.jobId)[0].supplier_order_id;
  sup.orders.delete(soid);
  await run(b);
  assert.equal(mm(b, "missing_supplier_order").length, 1);
  assert.equal(mm(b, "missing_supplier_order")[0].job_id, b.jobId);
});

test("read-only: one mismatch of several kinds, tables identical and zero mutating provider calls", async () => {
  const t = await submittedOrder();
  pay.orphanCharge(999);
  const pi = t.db.q("SELECT payment_intent_id FROM orders WHERE id = ?", t.orderId)[0].payment_intent_id;
  pay.dashboardRefund(pi, 10);
  pay.dispute(pi);
  sup.injectOrder("job_not_ours_0000000000000001");
  const before = snapshot(t);
  const calls = mutations();
  await run(t);
  assert.ok(mm(t).length >= 4);
  assert.equal(snapshot(t), before);
  assert.equal(mutations(), calls);
});

test("clearing: a corrected refund resolves its mismatch with reason cleared on the next run", async () => {
  const t = await submittedOrder();
  const row = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  pay.setRefund(row.provider_refund_id, "failed");
  await run(t);
  assert.equal(mm(t, "refund_state_mismatch")[0].state, "open");
  // Ops fixes D1 to match the provider (outside the job).
  t.db.raw.prepare("UPDATE refunds SET state = 'failed' WHERE id = ?").run(row.id);
  const prevEnd = t.db.q("SELECT window_end FROM ledger_runs")[0].window_end;
  await run(t, { now: later() + 120, window: { start: prevEnd - 72 * 3600 } });
  const [m] = mm(t, "refund_state_mismatch");
  assert.equal(m.state, "resolved");
  assert.equal(m.resolved_reason, "cleared");
});

test("resume and stale: a page budget of 1 leaves a partial run that the next ticks finish; one running row at a time; stale after 26 h", async () => {
  const t = await submittedOrder();
  pay.pageSize = 1;
  pay.orphanCharge(1);
  pay.orphanCharge(2);
  const r1 = await run(t, { pageBudget: 1 });
  assert.equal(r1.state, "partial");
  assert.equal(await quiet(() => W.runLedgerMatch(t.env, { start: true, now: later(), pageBudget: 1 })).then((x) => x.state), "partial", "a second start resumes the same run");
  let r;
  for (let i = 0; i < 20; i++) {
    r = await quiet(() => W.runLedgerMatch(t.env, { now: later(), pageBudget: 1 }));
    if (r.state === "ok") break;
  }
  assert.equal(r.state, "ok");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM ledger_runs")[0].n, 1);
  assert.equal(mm(t, "orphan_charge").length, 2, "no duplicate rows across ticks");
  assert.equal(await W.runLedgerMatch(t.env, { now: later() }), "idle");

  const lastOk = t.db.q("SELECT finished_at FROM ledger_runs")[0].finished_at;
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, lastOk + 25 * 3600)), false);
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, lastOk + 27 * 3600)), true);
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, lastOk + 27 * 3600 + 60)), false, "once a day");
  assert.equal(W.mockAlerts.filter((a) => a.key === "ledger_match_stale").length, 1);
});

test("supplier without list-by-date: reverse check not_supported; disabled flag does nothing", async () => {
  const t = await submittedOrder();
  sup.listing = false;
  await run(t);
  assert.equal(t.db.q("SELECT supplier_reverse FROM ledger_runs")[0].supplier_reverse, "not_supported");
  const off = await paidOrder({ env: { ...ENV, LEDGER_MATCH_ENABLED: undefined } });
  assert.equal(await W.runLedgerMatch(off.env, { start: true }), "disabled");
});

test("workbench: list for support, audited resolve for admin only, queue tab shows the order", async () => {
  const t = await submittedOrder();
  pay.dispute(t.db.q("SELECT payment_intent_id FROM orders WHERE id = ?", t.orderId)[0].payment_intent_id);
  await run(t);
  seedMember(t.db, "admin@example.test");
  seedMember(t.db, "support@example.test");
  t.db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "ledger test admin" }));
  t.db.raw.exec(grantRoleSql({ email: "support@example.test", role: "support", reason: "ledger test support" }));
  const S = asOperator("support@example.test");
  const A = asOperator("admin@example.test");
  const list = await quiet(() => t.call("GET", "/v1/admin/reconciliation", { headers: S, origin: null }));
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].kind, "dispute_unflagged");
  assert.equal(list.json.last_run.state, "ok");
  const q = await quiet(() => t.call("GET", "/v1/admin/orders?queue=reconciliation", { headers: S, origin: null }));
  assert.equal(q.json.items[0].id, t.orderId);
  const id = list.json.items[0].id;
  const body = { state: "acknowledged", reason: "dispute webhook replay scheduled", idempotency_key: "rec-0123456789abcdef" };
  assert.equal((await quiet(() => t.call("POST", `/v1/admin/reconciliation/${id}/resolve`, { headers: S, body }))).status, 403);
  const ok = await quiet(() => t.call("POST", `/v1/admin/reconciliation/${id}/resolve`, { headers: A, body }));
  assert.equal(ok.status, 200, ok.text);
  assert.equal(mm(t)[0].state, "acknowledged");
  assert.equal(mm(t)[0].resolve_audit_id, ok.json.audit_id);
  const again = await quiet(() => t.call("POST", `/v1/admin/reconciliation/${id}/resolve`, { headers: A, body }));
  assert.equal(again.json.audit_id, ok.json.audit_id);
  const rr = await quiet(() => t.call("POST", "/v1/admin/reconciliation/run", { headers: A, body: { reason: "manual run after a fix" } }));
  assert.equal(rr.status, 202, rr.text);
});
