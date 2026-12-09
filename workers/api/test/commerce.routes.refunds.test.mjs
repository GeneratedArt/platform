// Worklist 6 (#61 #66): refunds reached through the routes, fake payments and
// the mock supplier only. Each refund path is covered on its own (refunds,
// orders.cancel, admin.orders); this file sends two of them at one capture:
// the customer's cancel (POST /v1/orders/:id/cancel, full remainder) and an
// operator's partial refund (POST /v1/admin/orders/:id/actions). Whatever the
// interleaving, the refunded sum never passes the capture, and once the
// settle pass runs the whole capture is refunded exactly once.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
const restore = installAccessFetch();
after(restore);
let pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  W.resetMockSupplier(new W.MockSupplier());
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;
const key = (p) => `${p}-${++n}-0123456789abcdef`;
const yieldN = async (k) => { for (let i = 0; i < k; i++) await new Promise((r) => setImmediate(r)); };

async function setup() {
  const t = await quiet(() => paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } }));
  seedMember(t.db, "admin@example.test");
  t.db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "test suite admin" }));
  const order = () => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
  const live = () => t.db.q("SELECT COALESCE(SUM(amount_minor), 0) s FROM refunds WHERE order_id = ? AND state IN ('created','pending','succeeded')", t.orderId)[0].s;
  const providerSum = () => [...pay.refunds.values()].filter((r) => r.paymentIntentId === order().payment_intent_id && !["failed", "canceled"].includes(r.status)).reduce((s, r) => s + r.amountMinor, 0);
  // The cancel's response, with the log lines its request wrote (commerce alerts are log events).
  const cancel = () => captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": key("cx") }, body: { reason_code: "changed_mind" } }))
    .then((r) => Object.assign(r.result, { lines: r.lines }));
  const partial = (amount) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator("admin@example.test"), body: { action: "refund", reason: "partial refund for a scuff", idempotency_key: key("ad"), params: { amount_minor: amount } } }));
  return { ...t, order, live, providerSum, cancel, partial };
}

test("customer cancel and an operator partial refund race on one capture (19 interleavings): never over it; settled, exactly it", async (ctx) => {
  const tally = { admin_applied: 0, admin_refused: 0, cancel_refund_retried: 0 };
  // Every tick across the crossover (0-15), then a few wide gaps.
  const delays = [...Array.from({ length: 16 }, (_, k) => k), 30, 60, 120];
  for (let i = 0; i < delays.length; i++) {
    const t = await setup();
    const cap = t.order().captured_minor;
    const part = Math.max(1, Math.floor(cap * 0.3));
    const [c, a] = await Promise.all([
      // The admin route verifies an operator token first, so the cancel is delayed over a wide range of ticks.
      (async () => { await yieldN(delays[i]); return t.cancel(); })(),
      (async () => t.partial(part))(),
    ]);
    assert.equal(c.status, 200, `round ${i} cancel: ${c.text}`);
    // 200 applied; 422 amount_minor when the cancel's refund left less than the part; 409 when refused at the cap.
    assert.ok(a.status === 200 || a.status === 409 || (a.status === 422 && a.json.field === "amount_minor"), `round ${i} admin: ${a.status} ${a.text}`);
    tally[a.status === 200 ? "admin_applied" : "admin_refused"]++;
    if (c.lines.some((l) => l.includes("alert_cancel_refund_failed"))) tally.cancel_refund_retried++;
    assert.ok(t.live() <= cap, `round ${i}: ${t.live()} refunded of ${cap} before settle`);
    assert.ok(t.providerSum() <= cap, `round ${i}: provider ${t.providerSum()} of ${cap}`);
    for (let k = 0; k < 3; k++) await quiet(() => W.settleOpenCancellations(t.env));
    assert.equal(t.live(), cap, `round ${i}: the capture is refunded in full once settled`);
    assert.equal(t.providerSum(), cap, `round ${i}: the provider refunded exactly the capture`);
    assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ? AND reason = 'cancelled'", t.orderId)[0].n <= 1, true, `round ${i}: one cancel refund at most`);
  }
  // Which order of arrival each round reached varies by run; reported, not asserted. The read-then-insert window is
  // forced deterministically in the next test.
  ctx.diagnostic(`tally ${JSON.stringify(tally)}`);
});

test("an operator refund lands between the cancel's read and its insert: the cap refuses the cancel's refund, the settle pass refunds the remainder once", async () => {
  const t = await setup();
  const cap = t.order().captured_minor;
  const part = Math.floor(cap / 3);
  // One-shot seam: right after refundFor reads the refunded sum, an operator's refund is committed.
  const orig = t.db.prepare.bind(t.db);
  let armed = true;
  t.db.prepare = (sql) => {
    const st = orig(sql);
    if (armed && /SUM\(amount_minor\), 0\) AS s FROM refunds WHERE payment_intent_id = \?/.test(sql)) {
      const bind = st.bind.bind(st);
      st.bind = (...args) => {
        const b = bind(...args);
        const first = b.first.bind(b);
        b.first = async (...f) => {
          const r = await first(...f);
          armed = false;
          await W.requestRefund(t.env, { orderId: t.orderId, amountMinor: part, reason: "ops", requestedBy: "ops:test" });
          return r;
        };
        return b;
      };
    }
    return st;
  };
  const c = await t.cancel();
  t.db.prepare = orig;
  assert.equal(c.status, 200, c.text);
  assert.equal(armed, false, "the seam fired");
  assert.ok(c.lines.some((l) => l.includes("alert_cancel_refund_failed")), "the cancel's refund was refused at the cap");
  assert.equal(t.live(), part, "only the operator's refund so far; never over the capture");
  for (let k = 0; k < 3; k++) await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(t.live(), cap, "the settle pass refunds the remainder");
  assert.equal(t.providerSum(), cap);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ? AND reason = 'cancelled'", t.orderId)[0].n, 1);
});

test("an operator partial refund first, then the customer cancels: the cancel refunds only the remainder", async () => {
  const t = await setup();
  const cap = t.order().captured_minor;
  const part = Math.floor(cap / 4);
  assert.equal((await t.partial(part)).status, 200);
  assert.equal((await t.cancel()).status, 200);
  const rows = t.db.q("SELECT reason, amount_minor FROM refunds WHERE order_id = ? ORDER BY created_at, id", t.orderId);
  assert.deepEqual(rows.map((r) => r.amount_minor).sort((x, y) => x - y), [part, cap - part].sort((x, y) => x - y));
  assert.equal(t.live(), cap);
  assert.equal(t.providerSum(), cap);
});

test("after a full cancel refund an operator refund of one minor unit is refused before any provider call", async () => {
  const t = await setup();
  assert.equal((await t.cancel()).status, 200);
  const calls = pay.count("createRefund");
  const r = await t.partial(1);
  assert.equal(r.status >= 400, true, r.text);
  assert.equal(pay.count("createRefund"), calls);
  assert.equal(t.live(), t.order().captured_minor);
});
