// REL-509 (#76): workbench queue, order detail, audited actions and audit
// list. Test Access signer, fake payments, mock supplier, local D1.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo } from "./fixtures/commerce/builders.mjs";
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
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;
const key = () => `act-${++n}-0123456789abcdef`;

async function setup() {
  const t = await paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  seedMember(t.db, "admin@example.test");
  seedMember(t.db, "support@example.test");
  t.db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "test suite admin" }));
  t.db.raw.exec(grantRoleSql({ email: "support@example.test", role: "support", reason: "test suite support" }));
  t.A = () => asOperator("admin@example.test");
  t.S = () => asOperator("support@example.test");
  t.act = (headers, body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers, body }));
  t.get = (headers, path) => quiet(() => t.call("GET", path, { headers, origin: null }));
  return t;
}
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.orderId);
const audit = (t) => t.db.q("SELECT * FROM audit_log WHERE target_kind = 'order' ORDER BY at, rowid");

test("support refund: 403 role_forbidden, one denied audit row, no refund row, no provider call", async () => {
  const t = await setup();
  const r = await t.act(t.S(), { action: "refund", reason: "customer asked for money back", idempotency_key: key() });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "role_forbidden");
  assert.equal(refunds(t).length, 0);
  assert.equal(pay.count("createRefund"), 0);
  const a = audit(t);
  assert.equal(a.length, 1);
  assert.equal(a[0].outcome, "denied");
  assert.equal(a[0].actor_role, "support");
});

test("admin refund twice in parallel: one refunds row, one provider call, same audit_id; requested + applied rows", async () => {
  const t = await setup();
  const k = key();
  const body = { action: "refund", reason: "print arrived damaged, full refund", idempotency_key: k };
  const [a, b] = await Promise.all([t.act(t.A(), body), t.act(t.A(), body)]);
  assert.equal(a.status, 200, a.text);
  assert.equal(b.status, 200, b.text);
  assert.equal(a.json.audit_id, b.json.audit_id);
  assert.equal(refunds(t).length, 1);
  assert.equal(pay.count("createRefund"), 1);
  const rows = audit(t);
  assert.deepEqual(rows.map((r) => r.outcome), ["requested", "applied"]);
  assert.equal(rows[0].id, a.json.audit_id);
  assert.equal(JSON.parse(rows[0].after_json).refund_id, refunds(t)[0].id);
  const again = await t.act(t.A(), body);
  assert.equal(again.json.audit_id, a.json.audit_id);
  assert.equal(again.json.result, "refund_requested");
});

test("refund batch fails once: neither the refund row nor the audit row exists; the retry writes both", async () => {
  const t = await setup();
  const orig = t.db.batch.bind(t.db);
  let fail = true;
  t.db.batch = async (stmts) => {
    if (fail && stmts.length === 2) {
      fail = false;
      // Run the first statement then abort the transaction, as D1 would.
      throw new Error("D1_ERROR: injected batch failure");
    }
    return orig(stmts);
  };
  const body = { action: "refund", reason: "partial refund for a scuff", idempotency_key: key(), params: { amount_minor: 100 } };
  await assert.rejects(t.act(t.A(), body).then((r) => (r.status >= 500 ? Promise.reject(new Error(String(r.status))) : r)));
  assert.equal(refunds(t).length, 0);
  assert.equal(audit(t).length, 0);
  const ok = await t.act(t.A(), body);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(refunds(t).length, 1);
  assert.equal(refunds(t)[0].amount_minor, 100);
  t.db.batch = orig;
});

test("refund on a disputed order: 409 dispute_open, nothing written", async () => {
  const t = await setup();
  assert.equal(await W.advanceOrderStatus(t.env, t.orderId, "disputed", { kind: "payment_webhook" }), "moved");
  const r = await t.act(t.A(), { action: "refund", reason: "refund while disputed attempt", idempotency_key: key() });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "dispute_open");
  assert.equal(refunds(t).length, 0);
  assert.equal(pay.count("createRefund"), 0);
});

test("reprint on a delivered order, twice with one key and once more: one seq-2 reprint job", async () => {
  const t = await setup();
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  const P = { order_id: t.orderId, job_id: t.jobId };
  await quiet(() => W.tick(t.env, P, hold + 1));
  const soid = t.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", t.jobId)[0].supplier_order_id;
  sup.advance(soid, "shipped", { id: "shp_r" });
  await quiet(() => W.tick(t.env, P, hold + 60));
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P, hold + 86400));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "delivered");
  const k = key();
  const body = { action: "reprint", reason: "arrived creased, reprint approved", idempotency_key: k };
  const [a, b] = await Promise.all([t.act(t.A(), body), t.act(t.A(), body)]);
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.audit_id, b.json.audit_id);
  const second = await t.act(t.A(), { ...body, idempotency_key: key() });
  assert.equal(second.status, 409);
  const jobs = t.db.q("SELECT seq, kind FROM production_jobs WHERE order_id = ? ORDER BY seq", t.orderId);
  assert.deepEqual(jobs, [{ seq: 1, kind: "original" }, { seq: 2, kind: "reprint" }]);
  // The support role cannot reprint.
  assert.equal((await t.act(t.S(), { ...body, idempotency_key: key() })).status, 403);
});

test("note, open_issue and resolve_issue: one applied row each, in the same batch as the change", async () => {
  const t = await setup();
  const note = await t.act(t.S(), { action: "note", reason: "customer called about delivery", idempotency_key: key() });
  assert.equal(note.status, 200);
  const open = await t.act(t.S(), { action: "open_issue", reason: "customer reports a dent on arrival", idempotency_key: key(), params: { type: "damage" } });
  assert.equal(open.status, 200, open.text);
  const issueId = open.json.issue_id;
  assert.equal(t.db.q("SELECT source FROM order_issues WHERE id = ?", issueId)[0].source, "ops");
  assert.equal((await t.act(t.S(), { action: "resolve_issue", reason: "support cannot close issues", idempotency_key: key(), params: { issue_id: issueId } })).status, 403);
  const res = await t.act(t.A(), { action: "resolve_issue", reason: "replacement shipped, closing", idempotency_key: key(), params: { issue_id: issueId } });
  assert.equal(res.status, 200, res.text);
  const again = await t.act(t.A(), { action: "resolve_issue", reason: "closing an already closed one", idempotency_key: key(), params: { issue_id: issueId } });
  assert.equal(again.status, 409);
  const outcomes = audit(t).map((r) => `${r.action}:${r.outcome}`);
  assert.deepEqual(outcomes, ["note:applied", "open_issue:applied", "resolve_issue:denied", "resolve_issue:applied"]);
  assert.equal((await t.act(t.A(), { action: "note", reason: "short", idempotency_key: key() })).json.error, "reason_required");
});

test("queues: each lists exactly the orders whose persisted state belongs in it, each row with its persisted status; support and admin see the same rows", async () => {
  const t = await setup();
  const ids = {};
  for (const s of ["needs_attention", "refund_failed", "disputed", "delivered", "cancelled"]) {
    const { orderId } = await seedOrder(t.db, t.account);
    await driveTo(t.db, orderId, s);
    ids[s] = orderId;
  }
  // A paid order untouched for 3 h is stuck; the fresh paidOrder is not.
  const { orderId: stale } = await seedOrder(t.db, t.account);
  await driveTo(t.db, stale, "paid");
  t.db.raw.prepare("UPDATE orders SET updated_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 3 * 3600, stale);
  const status = (id) => t.db.q("SELECT status FROM orders WHERE id = ?", id)[0].status;
  const expect = {
    needs_attention: [ids.needs_attention],
    refund_failed: [ids.refund_failed],
    disputed: [ids.disputed],
    stuck: [stale],
    issues: [],
  };
  for (const [queue, want] of Object.entries(expect)) {
    const rows = {};
    for (const [who, h] of [["support", t.S()], ["admin", t.A()]]) {
      const r = await t.get(h, `/v1/admin/orders?queue=${queue}&limit=50`);
      assert.equal(r.status, 200, r.text);
      rows[who] = r.json.items;
      assert.deepEqual(r.json.items.map((i) => i.id).sort(), [...want].sort(), `${who} ${queue}`);
      for (const i of r.json.items) assert.equal(i.status, status(i.id), `${queue} row shows the persisted status`);
    }
    assert.deepEqual(rows.support.map((i) => [i.id, i.status]), rows.admin.map((i) => [i.id, i.status]), `${queue}: same rows for both roles`);
  }
  const all = await t.get(t.S(), "/v1/admin/orders?queue=all&limit=50");
  assert.equal(all.json.items.length, 7);
  for (const i of all.json.items) assert.equal(i.status, status(i.id));
});

test("queue, order detail and audit list: masks for support, full contact for admin, no image url, audit is admin-only", async () => {
  const t = await setup();
  await t.act(t.A(), { action: "open_issue", reason: "customer reports a dent on arrival", idempotency_key: key(), params: { type: "damage" } });
  const q = await t.get(t.S(), "/v1/admin/orders?queue=issues");
  assert.equal(q.status, 200, q.text);
  assert.equal(q.json.items.length, 1);
  assert.equal(q.json.items[0].id, t.orderId);
  assert.ok(q.json.items[0].flags.includes("issue_open"));
  assert.match(q.json.items[0].recipient_masked, /^.•••$/);
  assert.equal((await t.get(t.S(), "/v1/admin/orders?queue=refund_failed")).json.items.length, 0);
  assert.equal((await t.get(t.S(), "/v1/admin/orders?queue=bogus")).status, 400);
  assert.deepEqual((await t.get(t.S(), "/v1/admin/orders?queue=reconciliation")).json, { items: [], next_cursor: null });

  const s = await t.get(t.S(), `/v1/admin/orders/${t.orderId}`);
  assert.equal(s.status, 200);
  assert.equal(s.json.contact.email, null);
  assert.ok(!s.text.includes(t.email));
  assert.ok(!s.json.allowed_actions.includes("refund"));
  const a = await t.get(t.A(), `/v1/admin/orders/${t.orderId}`);
  assert.equal(a.json.contact.email, t.email);
  assert.ok(a.json.allowed_actions.includes("refund"));
  assert.equal(a.json.jobs[0].seq, 1);
  assert.equal(a.json.snapshot.master_state, "present");
  for (const r of [s, a]) assert.ok(!/https?:\/\/[^"]*\.(png|jpe?g|webp)/i.test(r.text) && !r.text.includes("master_key"), "no image url or storage key");

  assert.equal((await t.get(t.S(), "/v1/admin/audit")).status, 403);
  const au = await t.get(t.A(), `/v1/admin/audit?target_id=${t.orderId}`);
  assert.equal(au.status, 200);
  assert.equal(au.json.items.length, 1);
  assert.equal(au.json.items[0].action, "open_issue");
  // No member session or other cookie opens the workbench.
  assert.equal((await t.get({}, "/v1/admin/orders")).status, 404);
  assert.equal((await quiet(() => t.call("GET", "/v1/admin/orders", { cookie: t.cookie, origin: null }))).status, 404);
});
