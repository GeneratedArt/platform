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
  t.db.raw.prepare("UPDATE production_jobs SET state = 'delivered' WHERE id = ?").run(t.jobId); // the print arrived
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

test("full refund before the print has left: the print is cancelled first, never both refunded and printed (#66)", async () => {
  const t = await setup();
  const r = await t.act(t.A(), { action: "refund", reason: "customer changed their mind", idempotency_key: key() });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.result, r.json.order_status], ["refund_requested", "refund_pending"]);
  assert.equal(t.db.q("SELECT state FROM production_jobs WHERE id = ?", t.jobId)[0].state, "cancelled");
  assert.equal(refunds(t).length, 1);
  assert.deepEqual(audit(t).map((x) => x.outcome), ["requested", "applied"]);
  const h = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, h + 1));
  assert.equal(sup.count("createOrder"), 0);

  // The supplier has it and keeps it: no refund, unless the operator says so.
  const u = await setup();
  const hu = u.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", u.jobId)[0].h;
  await quiet(() => W.tick(u.env, { order_id: u.orderId, job_id: u.jobId }, hu + 1));
  sup.script.cancelOrder = () => ({ accepted: false, reason: "in_production" });
  const no = await u.act(u.A(), { action: "refund", reason: "customer changed their mind", idempotency_key: key() });
  assert.deepEqual([no.status, no.json.error, no.json.detail], [409, "cancel_refused", "in_production"]);
  assert.equal(refunds(u).length, 0);
  const part = await u.act(u.A(), { action: "refund", reason: "partial refund for the delay", idempotency_key: key(), params: { amount_minor: 100 } });
  assert.equal(part.status, 200, part.text);
  assert.equal(u.db.q("SELECT state FROM production_jobs WHERE id = ?", u.jobId)[0].state, "submitted", "a partial refund leaves the print alone");
  const yes = await u.act(u.A(), { action: "refund", reason: "goodwill, the print may go out", idempotency_key: key(), params: { without_supplier_cancel: true } });
  assert.equal(yes.status, 200, yes.text);
  assert.equal(refunds(u).reduce((n, x) => n + x.amount_minor, 0), u.db.q("SELECT captured_minor c FROM orders WHERE id = ?", u.orderId)[0].c);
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

test("refund: a statement failing late in the real D1 batch rolls back the refund and audit rows already inserted; the retry writes both", async () => {
  const t = await setup();
  const orig = t.db.batch.bind(t.db);
  let injected = 0;
  t.db.batch = (stmts) => {
    if (injected || !stmts.some((s) => /INSERT INTO refunds/.test(s.sql))) return orig(stmts);
    injected++;
    // NOT NULL failure only if both rows are visible inside the transaction,
    // so this proves they were written before the abort.
    return orig([...stmts, t.db.prepare("INSERT INTO roles (id) SELECT r.id FROM refunds r JOIN audit_log a ON a.target_id = r.order_id AND a.outcome = 'requested'")]);
  };
  const body = { action: "refund", reason: "partial refund for a scuff", idempotency_key: key(), params: { amount_minor: 100 } };
  const r = await t.act(t.A(), body);
  assert.equal(r.status, 500, r.text);
  assert.equal(injected, 1, "the refund went through a batch that aborted late");
  assert.equal(refunds(t).length, 0);
  assert.equal(audit(t).length, 0);
  assert.equal(pay.count("createRefund"), 0, "no money moved");
  const ok = await t.act(t.A(), body);
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(refunds(t).map((x) => x.amount_minor), [100]);
  assert.deepEqual(audit(t).map((x) => x.outcome), ["requested", "applied"]);
  assert.equal(JSON.parse(audit(t)[0].after_json).refund_id, refunds(t)[0].id);
  assert.equal(pay.count("createRefund"), 1);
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

async function delivered(t) {
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  const P = { order_id: t.orderId, job_id: t.jobId };
  await quiet(() => W.tick(t.env, P, hold + 1));
  const soid = t.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", t.jobId)[0].supplier_order_id;
  sup.advance(soid, "shipped", { id: "shp_r" });
  await quiet(() => W.tick(t.env, P, hold + 60));
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P, hold + 86400));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "delivered");
}

test("reprint on a delivered order, twice with one key and once more: one seq-2 reprint job", async () => {
  const t = await setup();
  await delivered(t);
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

test("reprint on a delivered order with an open issue, submitted twice: one seq-2 job and, once it runs, one supplier create for it", async () => {
  const t = await setup();
  await delivered(t);
  const open = await t.act(t.S(), { action: "open_issue", reason: "customer reports a dent on arrival", idempotency_key: key(), params: { type: "damage" } });
  assert.equal(open.status, 200, open.text);
  const body = { action: "reprint", reason: "arrived dented, reprint approved", idempotency_key: key() };
  const first = await t.act(t.A(), body);
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.json.result, first.json.order_status], ["reprinted", "in_hold"]);
  assert.deepEqual((await t.act(t.A(), body)).json, first.json);
  const jobs = t.db.q("SELECT id, seq, kind FROM production_jobs WHERE order_id = ? ORDER BY seq", t.orderId);
  assert.deepEqual(jobs.map((j) => [j.seq, j.kind]), [[1, "original"], [2, "reprint"]]);
  assert.equal(t.db.q("SELECT state FROM order_issues WHERE id = ?", open.json.issue_id)[0].state, "open");
  const creates = (id) => sup.calls.filter((c) => c.op === "createOrder" && c.input.payload.reference === id).length;
  assert.equal(creates(jobs[1].id), 0, "nothing sent before the job runs");
  const P2 = { order_id: t.orderId, job_id: jobs[1].id };
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", jobs[1].id)[0].hold_until;
  for (let i = 1; i <= 3; i++) await quiet(() => W.tick(t.env, P2, hold + i * 60));
  assert.equal(creates(jobs[1].id), 1);
  assert.equal(creates(jobs[0].id), 1);
  assert.equal(sup.count("createOrder"), 2);
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "in_production");
});

test("an issue an operator opened is internal: not in the customer's list or timeline, and it takes none of their three reports", async () => {
  const t = await setup();
  for (let i = 0; i < 3; i++) assert.equal((await t.act(t.S(), { action: "open_issue", reason: `SENTINEL-OPS-${i} seems difficult`, idempotency_key: key(), params: { type: "damage" } })).status, 200);
  const mine = (path) => t.call("GET", `/v1/orders/${t.orderId}${path}`, { cookie: t.cookie });
  const list = await mine("/issues");
  assert.deepEqual(list.json.issues, []);
  const o = await mine("");
  assert.ok(!o.text.includes("SENTINEL-OPS"));
  assert.equal(o.json.order.timeline.some((e) => e.label === "Problem reported"), false);
  assert.equal(o.json.order.actions.can_report, true);
  const rep = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/issues`, { cookie: t.cookie, headers: { "Idempotency-Key": "own-report-0123456789" }, body: { type: "damage", description: "my own words" } }));
  assert.equal(rep.status, 201, rep.text);
  assert.deepEqual((await mine("/issues")).json.issues.map((i) => i.description), ["my own words"]);
  const ops = await t.get(t.S(), `/v1/admin/orders/${t.orderId}`);
  assert.equal(JSON.stringify(ops.json).match(/SENTINEL-OPS-\d/g).length >= 3, true, "operators still read theirs");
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

const LEDGER = "INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, order_id, expected_json, actual_json, first_seen_at, last_seen_at, state) VALUES (?, ?, 'lr_t', 'amount_mismatch', 'critical', 'payment', ?, '{}', '{}', ?, ?, 'open')";

test("reconciliation queue pages through every order, once each, also when they share a second", async () => {
  const t = await setup();
  const at = Math.floor(Date.now() / 1000) - 60;
  const want = [];
  for (let i = 0; i < 5; i++) {
    const { orderId } = await seedOrder(t.db, t.account);
    await driveTo(t.db, orderId, "paid");
    t.db.raw.prepare("UPDATE orders SET created_at = ? WHERE id = ?").run(at - (i >> 1), orderId);
    // Two mismatches on one order are still one row.
    for (const k of ["a", "b"]) t.db.raw.prepare(LEDGER).run(`lm_${k.repeat(23)}${i}`, `page-${k}-${i}`, orderId, at, at);
    want.push(orderId);
  }
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const r = await t.get(t.S(), `/v1/admin/orders?queue=reconciliation&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(r.status, 200, r.text);
    seen.push(...r.json.items.map((x) => x.id));
    cursor = r.json.next_cursor;
  } while (cursor && ++pages < 10);
  assert.equal(seen.length, 5);
  assert.deepEqual([...seen].sort(), [...want].sort());
});

test("a refund the provider never received is in the stuck queue after two hours, unless a dispute holds it back", async () => {
  const t = await setup();
  pay.script.createRefund = () => { throw new W.PaymentError("unavailable"); };
  const r = await t.act(t.A(), { action: "refund", reason: "print arrived damaged, part refund", idempotency_key: key(), params: { amount_minor: 100 } });
  assert.equal(r.status, 502, r.text);
  assert.equal(refunds(t)[0].state, "created");
  const stuck = async () => (await t.get(t.S(), "/v1/admin/orders?queue=stuck")).json.items.map((i) => i.id);
  // Only the refund's age counts here, not the order's.
  t.db.raw.prepare("UPDATE orders SET updated_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000), t.orderId);
  assert.deepEqual(await stuck(), [], "the sweeper gets two hours first");
  t.db.raw.exec("UPDATE refunds SET created_at = created_at - 10800");
  assert.deepEqual(await stuck(), [t.orderId]);
  const d = `dp_${"a".repeat(12)}`;
  t.db.raw
    .prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, opened_at, updated_at) SELECT ?, id, payment_intent_id, captured_minor, 'EUR', 'fraudulent', 'needs_response', 1, 1 FROM orders WHERE id = ?")
    .run(d, t.orderId);
  assert.deepEqual(await stuck(), []);
});
