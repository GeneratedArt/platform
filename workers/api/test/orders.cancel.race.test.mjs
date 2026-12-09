// REL-406 (#66) acceptance: 100 paid orders, one cancel and one submit
// fired together on each. Cancel and submit compete on one conditional
// update of the job row; whatever the interleaving, no order ends with both
// a refund and a live supplier order, and no order has two supplier orders.

import assert from "node:assert/strict";
import { test } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const N = 100;

const yieldN = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test(`${N} cancel/submit pairs: exactly one wins the job row; never a refund with a live supplier order`, async () => {
  const sup = new W.MockSupplier({ dedupe: false });
  W.resetMockSupplier(sup);
  const pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  const tally = { cancelled_before_submit: 0, submitted_then_cancelled: 0, submitted_cancel_open: 0, submitted_cancel_refused: 0 };
  await captureLogs(async () => {
    for (let i = 0; i < N; i++) {
      const t = await paidOrder();
      const p = { order_id: t.orderId, job_id: t.jobId };
      const cancel = (async () => { await yieldN(i); return W.requestCancel(t.env, t.orderId, "customer", `race-${i}-0123456789abcdef`); })();
      const submit = (async () => { await yieldN(i % 3); return W.steps.stepSubmit(t.env, p).catch((e) => ({ error: e.code })); })();
      await Promise.all([cancel, submit]);
      if (i % 3 === 0) await W.settleOpenCancellations(t.env); // some pending cancels are settled, some left open
      const job = t.db.q("SELECT state, supplier_order_id FROM production_jobs WHERE id = ?", t.jobId)[0];
      const live = [...sup.orders.values()].filter((o) => o.reference === t.jobId && !o.cancelled).length;
      const all = [...sup.orders.values()].filter((o) => o.reference === t.jobId).length;
      const refunds = t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId)[0].n;
      const cx = t.db.q("SELECT state FROM order_cancellations WHERE order_id = ?", t.orderId)[0];
      const status = t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status;
      assert.ok(!(refunds > 0 && live > 0), `order ${i}: refund with a live supplier order`);
      assert.ok(all <= 1, `order ${i}: ${all} supplier orders`);
      assert.ok(refunds <= 1, `order ${i}: ${refunds} refunds`);
      if (all === 0) {
        assert.equal(job.state, "cancelled", `order ${i}`);
        assert.equal(status, "refund_pending");
        assert.equal(refunds, 1);
        tally.cancelled_before_submit++;
      } else if (job.state === "cancelled") {
        assert.equal(live, 0);
        assert.equal(refunds, 1);
        tally.submitted_then_cancelled++;
      } else {
        assert.equal(job.state, "submitted", `order ${i}`);
        assert.equal(refunds, 0);
        assert.ok(cx && ["requested", "supplier_cancel_pending", "refused"].includes(cx.state), `order ${i}: ${cx?.state}`);
        if (cx.state === "refused") tally.submitted_cancel_refused++;
        else tally.submitted_cancel_open++;
      }
    }
  });
  // Both sides won some races, so the lock was really contested.
  assert.ok(tally.cancelled_before_submit > 0, JSON.stringify(tally));
  assert.ok(tally.submitted_then_cancelled + tally.submitted_cancel_open + tally.submitted_cancel_refused > 0, JSON.stringify(tally));
  assert.equal(pay.count("createRefund"), tally.cancelled_before_submit + tally.submitted_then_cancelled);
});
