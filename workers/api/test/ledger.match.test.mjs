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
  // Across UTC midnight: still one page per 24 h, then one more after.
  const midnight = (Math.floor((lastOk + 27 * 3600) / 86400) + 2) * 86400;
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, midnight - 30)), true);
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, midnight + 30)), false, "no second page a minute later on the next day");
  assert.equal(await quiet(() => W.checkLedgerStale(t.env, midnight - 30 + 86400)), true);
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
  assert.deepEqual(list.json.report.open, [{ kind: "dispute_unflagged", severity: list.json.items[0].severity, count: 1 }]);
  assert.equal(list.json.report.last_ok_at, list.json.last_run.finished_at);
  assert.ok(list.json.last_run.payment_objects >= 1);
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

// ── #79 acceptance additions ─────────────────────────────────────────────

test("five agreeing states: paid, partly refunded, fully refunded, disputed (flagged in D1) and expired before payment → ok, zero mismatches", async () => {
  const states = {
    paid: async () => {},
    partly_refunded: async (t) => {
      await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
    },
    fully_refunded: async (t) => {
      const cap = t.db.q("SELECT captured_minor c FROM orders WHERE id = ?", t.orderId)[0].c;
      const r = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap, reason: "ops", requestedBy: "ops:test" }));
      pay.setRefund(r.provider_refund_id, "succeeded");
      await quiet(() => W.applyRefundEvent(t.env, pay.refunds.get(r.provider_refund_id)));
      assert.equal(t.db.q("SELECT state FROM refunds WHERE id = ?", r.id)[0].state, "succeeded");
    },
    disputed: async (t) => {
      const pi = t.db.q("SELECT payment_intent_id FROM orders WHERE id = ?", t.orderId)[0].payment_intent_id;
      await quiet(() => W.applyDisputeEvent(t.env, pay.dispute(pi)));
      assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "disputed");
    },
    expired_before_payment: async (t) => {
      // A second order on the same account that never paid: nothing at the provider.
      const { seedOrder } = await import("./fixtures/commerce/builders.mjs");
      const o = await seedOrder(t.db, t.account.id ?? t.account);
      t.db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, idempotency_key, status, created_at) VALUES ('ca_expired_1', ?, 1, 'fake', ?, 'expired', ?)").run(o.orderId, `checkout:${o.orderId}:1`, Math.floor(Date.now() / 1000));
      assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", o.orderId)[0].status, "awaiting_payment");
    },
  };
  for (const [name, make] of Object.entries(states)) {
    pay = new W.FakePayments();
    W.resetFakePayments(pay);
    sup = new W.MockSupplier();
    W.resetMockSupplier(sup);
    const t = await submittedOrder();
    await make(t);
    const r = await run(t);
    assert.equal(r.state, "ok", `${name}: ${JSON.stringify(r)}`);
    assert.deepEqual(mm(t).map((m) => m.kind), [], name);
  }
});

test("48 h later: a refund that turns failed two days after creation is caught by the daily run through the 72 h overlap", async () => {
  const t = await submittedOrder();
  const T = later();
  const row = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  assert.equal((await run(t, { now: T })).state, "ok");
  assert.equal((await run(t, { now: T + 24 * 3600 })).state, "ok");
  assert.equal(mm(t).length, 0);
  pay.setRefund(row.provider_refund_id, "failed", "expired_or_canceled_card"); // day 2
  const r = await run(t, { now: T + 48 * 3600 });
  assert.equal(r.state, "ok");
  const [m] = mm(t, "refund_state_mismatch");
  assert.equal(m.state, "open");
  const w = t.db.q("SELECT window_start, window_end FROM ledger_runs ORDER BY started_at DESC LIMIT 1")[0];
  assert.equal(w.window_end - w.window_start, 24 * 3600 + 72 * 3600, "the window reaches 72 h behind the previous run's end");
});

test("provider outage mid-run: a timeout on page 2 keeps the cursor, alerts once, and the next tick resumes; no duplicate rows, no lost objects", async () => {
  const t = await submittedOrder();
  pay.pageSize = 1;
  for (const a of [1, 2, 3]) pay.orphanCharge(a);
  let calls = 0;
  pay.script.listPayments = () => {
    calls++;
    if (calls === 2) throw Object.assign(new Error("upstream timeout"), { code: "timeout" });
  };
  const r1 = await run(t);
  assert.equal(r1.state, "failed");
  assert.equal(W.mockAlerts.filter((a) => a.key === "ledger_match_failed").length, 1);
  const row = t.db.q("SELECT state, error, cursor_json FROM ledger_runs")[0];
  assert.equal(row.state, "partial");
  assert.equal(row.error, "timeout");
  assert.equal(JSON.parse(row.cursor_json).phase, "payments");
  let r;
  for (let i = 0; i < 20; i++) {
    r = await quiet(() => W.runLedgerMatch(t.env, { now: later() }));
    if (r === "idle" || r.state === "ok") break;
  }
  assert.equal(r.state, "ok");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM ledger_runs")[0].n, 1);
  assert.equal(mm(t, "orphan_charge").length, 3);
  assert.equal(new Set(mm(t).map((m) => m.dedupe_key)).size, mm(t).length);
});

test("supplier outage during the reverse check: the run stops on the supplier phase with an alert and a later tick finishes it", async () => {
  const t = await submittedOrder();
  const orig = sup.listOrders.bind(sup);
  sup.listOrders = async () => {
    throw Object.assign(new Error("supplier 503"), { code: "unavailable" });
  };
  const r = await run(t);
  assert.equal(r.state, "failed", JSON.stringify(r)); // the run keeps its cursor on the supplier phase
  assert.equal(JSON.parse(t.db.q("SELECT cursor_json FROM ledger_runs")[0].cursor_json).phase, "supplier");
  sup.listOrders = orig;
  let r2;
  for (let i = 0; i < 10; i++) {
    r2 = await quiet(() => W.runLedgerMatch(t.env, { start: i === 0 && r.state === "ok", now: later() + 24 * 3600 }));
    if (r2 === "idle" || r2.state === "ok") break;
  }
  const last = t.db.q("SELECT state, supplier_reverse FROM ledger_runs ORDER BY started_at DESC LIMIT 1")[0];
  assert.equal(last.state, "ok");
  assert.equal(last.supplier_reverse, "ok");
  assert.deepEqual(mm(t), []);
});

test("every remaining kind opens once and is not duplicated by a second run: duplicate_charge, amount_or_currency_mismatch, mode_mismatch, refund_sum_exceeds_captured, supplier_state_ahead, order_status_mismatch", async () => {
  const cases = {
    duplicate_charge: (t) => pay.orphanCharge(1345, "EUR", t.orderId), // a second charge on a paid order
    amount_or_currency_mismatch: (t) => t.db.raw.prepare("UPDATE orders SET captured_minor = captured_minor + 1 WHERE id = ?").run(t.orderId),
    mode_mismatch: () => (pay.livemode = true),
    refund_sum_exceeds_captured: (t) => {
      const o = t.db.q("SELECT payment_intent_id pi, captured_minor c FROM orders WHERE id = ?", t.orderId)[0];
      pay.dashboardRefund(o.pi, o.c + 1, "succeeded");
    },
    supplier_state_ahead: (t) => sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s, "shipped"),
    order_status_mismatch: async (t) => {
      const { seedOrder } = await import("./fixtures/commerce/builders.mjs");
      const o = await seedOrder(t.db, t.account.id ?? t.account);
      t.db.raw.prepare("UPDATE orders SET payment_intent_id = 'pi_unclaimed_1', currency = 'EUR' WHERE id = ?").run(o.orderId);
      pay.extraPayments.push({ id: "pi_unclaimed_1", status: "succeeded", amountMinor: t.db.q("SELECT captured_minor c FROM orders WHERE id = ?", o.orderId)[0].c ?? 0, currency: "EUR", orderId: o.orderId, livemode: false, created: pay.clock() });
    },
  };
  for (const [kind, make] of Object.entries(cases)) {
    pay = new W.FakePayments();
    W.resetFakePayments(pay);
    sup = new W.MockSupplier();
    W.resetMockSupplier(sup);
    const t = await submittedOrder();
    await make(t);
    await run(t);
    assert.equal(mm(t, kind).length, 1, `${kind}: ${JSON.stringify(mm(t).map((m) => m.kind))}`);
    await run(t, { now: later() + 60 });
    assert.equal(mm(t, kind).length, 1, `${kind}: second run`);
    assert.equal(new Set(mm(t).map((m) => m.dedupe_key)).size, mm(t).length);
  }
});

// ── both directions, recurrence, coverage ────────────────────────────────

test("ours to theirs: a payment, a refund and an open dispute the provider does not have, or has closed", async () => {
  const t = await submittedOrder();
  const row = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  const o = t.db.q("SELECT payment_intent_id pi FROM orders")[0];
  const d = pay.dispute(o.pi);
  await quiet(() => W.applyDisputeEvent(t.env, d));
  pay.setDispute(d.id, "won"); // its closing event never arrived
  t.db.raw.prepare("UPDATE disputes SET opened_at = opened_at - 8640000").run(); // 100 days old
  pay.refunds.delete(row.provider_refund_id);
  pay.sessions.clear();
  await run(t);
  assert.deepEqual(mm(t).map((m) => [m.kind, m.severity, m.order_id === t.orderId]).sort(), [["dispute_state_mismatch", "critical", true], ["missing_payment", "critical", true], ["missing_refund", "critical", true]]);
  await quiet(() => W.applyDisputeEvent(t.env, pay.disputes.get(d.id)));
  await run(t, { now: later() + 60 });
  assert.equal(mm(t, "dispute_state_mismatch")[0].state, "resolved", "clears whatever its age");
});

test("a provider that fails, rather than not finding it, opens nothing and keeps the cursor", async () => {
  const t = await submittedOrder();
  pay.script.retrievePayment = () => { throw Object.assign(new Error("x"), { code: "unavailable" }); };
  assert.equal((await run(t)).state, "failed");
  assert.deepEqual([mm(t), JSON.parse(t.db.q("SELECT cursor_json c FROM ledger_runs")[0].c).phase], [[], "our_payments"]);
});

test("a second payment already refunded in full is not a mismatch; one whose refund failed is", async () => {
  const t = await submittedOrder();
  const p = pay.orphanCharge(1345, "EUR", t.orderId);
  const add = (state) => t.db.raw.prepare("INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at) VALUES ('ref_s', ?, ?, 1345, 1345, 'EUR', 'duplicate_payment', ?, 'refund:ref_s', 'system', 1, 1)").run(t.orderId, p.id, state);
  add("pending");
  await run(t);
  assert.deepEqual(mm(t), []);
  t.db.raw.exec("UPDATE refunds SET state = 'failed'");
  await run(t, { now: later() + 60 });
  assert.equal(mm(t, "duplicate_charge").length, 1);
});

test("a mismatch that comes back pages again; one an operator settled stays settled until the facts change", async () => {
  const t = await submittedOrder();
  const p = pay.orphanCharge(4200);
  const pages = () => W.mockAlerts.filter((a) => a.key === "ledger_mismatch:orphan_charge").length;
  await run(t);
  assert.equal(pages(), 1);
  const settle = (reason) => t.db.raw.prepare("UPDATE ledger_mismatches SET state = 'resolved', resolved_reason = ?").run(reason);
  settle("operator");
  await run(t, { now: later() + 60 });
  assert.deepEqual([mm(t)[0].state, pages()], ["resolved", 1]);
  settle("cleared");
  await run(t, { now: later() + 120 });
  assert.equal(mm(t)[0].state, "open");
  settle("operator");
  pay.extraPayments.find((x) => x.id === p.id).amountMinor = 4300;
  await run(t, { now: later() + 180 });
  assert.equal(mm(t)[0].state, "open");
  assert.deepEqual(W.mockAlerts.filter((a) => a.key === "ledger_mismatch:orphan_charge").length, pages());
});

test("windows: a manual run over a later or future window leaves no gap for the daily run", async () => {
  const t = await submittedOrder();
  const T = later();
  await run(t, { now: T });
  const W1 = T - 600;
  await run(t, { now: T + 10 * 86400, window: { start: T + 9 * 86400, end: T + 99 * 86400 } });
  const w = () => t.db.q("SELECT window_start s, window_end e FROM ledger_runs ORDER BY started_at DESC LIMIT 1")[0];
  assert.equal(w().e, T + 10 * 86400 - 600, "never past the lag");
  await run(t, { now: T + 10 * 86400 + 60 });
  assert.equal(w().s, W1 - 72 * 3600);
});

test("volume: one tick stops after about 200 objects and the next ones finish the run", async () => {
  const t = await submittedOrder();
  for (let i = 0; i < 350; i++) pay.orphanCharge(100 + i);
  let r = await run(t);
  assert.equal(r.state, "partial");
  assert.equal(t.db.q("SELECT payment_objects n FROM ledger_runs")[0].n, 200);
  for (let i = 0; i < 6 && r.state === "partial"; i++) r = await quiet(() => W.runLedgerMatch(t.env, { now: later() }));
  assert.equal(r.state, "ok");
  assert.equal(mm(t, "orphan_charge").length, 350);
});
