// REL-604b (GeneratedArt/platform#81): the table collectors in
// src/jobs/alertCollectors.ts, on the real consumer schema with synthetic
// orders, jobs, refunds, disputes, attention rows and sweeper runs. Each rule
// fires just over its limit and stays clear just under it; an alert body holds
// counts and ages only, never an order id, public number or amount.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, seedAccount, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrder, driveTo, loadCommerceWorker, paidOrder } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const NOW = 1_900_000_000;
const byId = Object.fromEntries(R.RULES.map((r) => [r.id, r]));
const rid = (p) => `${p}_${randomBytes(5).toString("hex")}`;

function setup(over = {}) {
  const db = commerceDb({ withProofs: false });
  const env = makeEnv({ CONSUMER_DB: db, ALERT_MOCK: "1", ...over });
  const T = R.thresholds(env);
  return { db, env, T, account: seedAccount(db) };
}

async function order(s, status, cols = {}) {
  const { orderId } = await seedOrder(s.db, s.account);
  if (status !== "awaiting_payment") await driveTo(s.db, orderId, status);
  for (const [k, v] of Object.entries(cols)) s.db.raw.prepare(`UPDATE orders SET ${k} = ? WHERE id = ?`).run(v, orderId);
  return orderId;
}

function job(s, orderId, state, updatedAt) {
  s.db.raw.prepare(
    `INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at)
     VALUES (?, ?, 1, 'original', ?, 'mock', 'system', ?, ?)`,
  ).run(rid("job"), orderId, state, updatedAt, updatedAt);
}

function refund(s, orderId, state, createdAt) {
  const id = rid("rf");
  s.db.raw.prepare(
    `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at)
     VALUES (?, ?, ?, 1345, 100, 'EUR', 'ops', ?, ?, 'ops', ?, ?)`,
  ).run(id, orderId, rid("pi"), state, `refund:${id}`, createdAt, createdAt);
}

function workflowFailed(s, orderId, endedAt = null) {
  job(s, orderId, "submitted", NOW - 60);
  const { id } = s.db.q("SELECT id FROM production_jobs WHERE order_id = ?", orderId)[0];
  s.db.raw.prepare(
    `INSERT INTO job_fulfilment (job_id, order_id, hold_until, workflow_instance_id, workflow_started_at, ended_at, end_reason, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'workflow_errored', ?)`,
  ).run(id, orderId, NOW - 600, id, NOW - 600, endedAt, NOW);
}

const sample = (s, id) => R.collectorFor(byId[id])(s.env, NOW);
const firing = async (s, id) => R.judge(byId[id], await sample(s, id), s.T).firing;

test("every table rule reads zero on an empty commerce database, so none fires and none is unavailable", async () => {
  const s = setup();
  for (const r of R.RULES.filter((x) => "table" in x.source)) {
    const got = await sample(s, r.id);
    assert.ok(got, `${r.code} unavailable`);
    assert.equal(R.judge(r, got, s.T).firing, false, r.code);
  }
});

test("a database without the commerce tables reports the table rules unavailable, not zero", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  env.CONSUMER_DB.raw.exec("DROP TABLE IF EXISTS refunds");
  assert.equal(await R.collectorFor(byId.refund_pending_long)(env, NOW), null);
});

test("W4 and R1 count orders in their status; R3 counts open disputes and gives hours to the earliest due date", async () => {
  const s = setup();
  assert.equal(await firing(s, "paid_unfulfillable"), false);
  await order(s, "paid_unfulfillable");
  assert.equal(await firing(s, "paid_unfulfillable"), true);

  const o = await order(s, "paid");
  refund(s, o, "failed", NOW - 10);
  assert.equal(await firing(s, "refund_failed"), true, "a second payment's failed refund leaves the order paid, and the money is still owed");
  refund(s, o, "pending", NOW - 5);
  s.db.raw.prepare("UPDATE refunds SET payment_intent_id = 'pi_second' WHERE order_id = ?").run(o);
  assert.equal(await firing(s, "refund_failed"), false, "a failed row covered by a later refund is history (S07, #238)");
  await order(s, "refund_failed");
  assert.equal(await firing(s, "refund_failed"), true, "an order in the refund-failed queue pages");

  const d = await order(s, "paid");
  s.db.raw.prepare(`INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, due_by, opened_at, updated_at) VALUES (?, ?, 'pi', 1345, 'EUR', 'needs_response', ?, ?, ?)`)
    .run(rid("dp"), d, NOW + 72 * 3600 + 10, NOW - 60, NOW - 60);
  const got = await sample(s, "dispute_opened");
  assert.deepEqual(got, { count: 1, due_in_h: 72 });
  s.db.raw.prepare("UPDATE disputes SET closed_at = ?, outcome = 'won'").run(NOW);
  assert.deepEqual(await sample(s, "dispute_opened"), { count: 0 });
});

test("S1 fires for a paid order whose job is still queued after the hold plus 15 minutes, and not at the limit", async () => {
  const s = setup();
  const lim = byId.paid_without_job.test.limitSeconds(s.T);
  job(s, await order(s, "paid", { paid_at: NOW - lim }), "queued", NOW - lim);
  assert.equal(await firing(s, "paid_without_job"), false, "exactly at the limit");
  const late = await order(s, "paid", { paid_at: NOW - lim - 1 });
  job(s, late, "queued", NOW - lim - 1);
  assert.equal(await firing(s, "paid_without_job"), true);
  s.db.raw.prepare("UPDATE production_jobs SET state = 'submitting' WHERE order_id = ?").run(late);
  assert.equal(await firing(s, "paid_without_job"), false, "a job that moved clears it");
});

test("S2 and S3 age production jobs by state; S4 ages open attention rows", async () => {
  const s = setup();
  const lim2 = byId.job_stuck_submitting.test.limitSeconds(s.T);
  const lim3 = byId.production_overdue.test.limitSeconds(s.T);
  job(s, await order(s, "paid"), "submitting", NOW - lim2);
  job(s, await order(s, "paid"), "in_production", NOW - lim3);
  assert.equal(await firing(s, "job_stuck_submitting"), false);
  assert.equal(await firing(s, "production_overdue"), false);
  job(s, await order(s, "paid"), "submitting", NOW - lim2 - 1);
  job(s, await order(s, "paid"), "in_production", NOW - lim3 - 1);
  assert.equal(await firing(s, "job_stuck_submitting"), true);
  assert.equal(await firing(s, "production_overdue"), true);

  const lim4 = byId.needs_attention_stale.test.limitSeconds(s.T);
  const att = (o, at, resolved = null) => s.db.raw.prepare(`INSERT INTO order_attention (id, order_id, reason, opened_at, deadline_at, resolved_at, resolution) VALUES (?, ?, 'address', ?, ?, ?, ?)`)
    .run(rid("at"), o, at, at + 7 * 86400, resolved, resolved ? "cleared" : null);
  att(await order(s, "paid"), NOW - lim4);
  att(await order(s, "paid"), NOW - lim4 - 500, NOW - 10);
  assert.equal(await firing(s, "needs_attention_stale"), false, "at the limit, and a resolved one");
  att(await order(s, "paid"), NOW - lim4 - 1);
  assert.equal(await firing(s, "needs_attention_stale"), true);
});

test("R2 ages pending refunds from creation; W3 sums sweeper repairs over its window only", async () => {
  const s = setup();
  const lim = byId.refund_pending_long.test.limitSeconds(s.T);
  const o = await order(s, "paid");
  refund(s, o, "pending", NOW - lim);
  assert.equal(await firing(s, "refund_pending_long"), false);
  refund(s, o, "pending", NOW - lim - 1);
  assert.equal(await firing(s, "refund_pending_long"), true);

  const run = (at, repaired) => s.db.raw.prepare("INSERT INTO sweeper_runs (id, started_at, unclaimed_repaired) VALUES (?, ?, ?)").run(rid("sw"), at, repaired);
  run(NOW - 2 * 3600, 5);
  run(NOW - 60, 0);
  assert.equal(await firing(s, "sweeper_repaired_paid_claim"), false, "an old repair is outside the window");
  run(NOW - 60, 1);
  assert.equal(await firing(s, "sweeper_repaired_paid_claim"), true);
});

test("one evaluation over seeded rows fires each table rule; only B1 and T1 stay unavailable; bodies carry no identifier", async () => {
  const s = setup();
  const lim = (id) => byId[id].test.limitSeconds(s.T);
  const ids = [];
  const keep = async (st, cols) => { const o = await order(s, st, cols); ids.push(o); return o; };
  await keep("paid_unfulfillable");
  job(s, await keep("paid", { paid_at: NOW - lim("paid_without_job") - 60 }), "queued", NOW - lim("paid_without_job") - 60);
  job(s, await keep("paid"), "submitting", NOW - lim("job_stuck_submitting") - 60);
  job(s, await keep("paid"), "in_production", NOW - lim("production_overdue") - 60);
  s.db.raw.prepare(`INSERT INTO order_attention (id, order_id, reason, opened_at, deadline_at) VALUES (?, ?, 'other', ?, ?)`).run(rid("at"), await keep("paid"), NOW - lim("needs_attention_stale") - 60, NOW);
  workflowFailed(s, await keep("in_production"));
  const r = await keep("refund_failed");
  refund(s, r, "failed", NOW - 10);
  refund(s, r, "pending", NOW - lim("refund_pending_long") - 60);
  s.db.raw.prepare(`INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, due_by, opened_at, updated_at) VALUES (?, ?, 'pi', 1345, 'EUR', 'needs_response', ?, ?, ?)`).run(rid("dp"), await keep("paid"), NOW + 5 * 3600, NOW, NOW);
  s.db.raw.prepare("INSERT INTO sweeper_runs (id, started_at, unclaimed_repaired) VALUES (?, ?, 2)").run(rid("sw"), NOW - 60);

  const start = R.mockAlerts.length;
  const { result, lines } = await captureLogs(() => R.evaluateAlerts(s.env, NOW));
  const tableRules = R.RULES.filter((x) => "table" in x.source).map((x) => x.id).sort();
  assert.deepEqual(result.fired.filter((id) => tableRules.includes(id)).sort(), tableRules);
  assert.deepEqual(result.unavailable.sort(), ["backup_missing", "retention_missing"]);
  assert.deepEqual(result.failed, []);
  const sent = R.mockAlerts.slice(start);
  const text = JSON.stringify(sent) + sent.map((a) => R.alertText(a, s.env)).join("\n") + lines.join("\n");
  const publics = s.db.q("SELECT public_number FROM orders").map((x) => x.public_number);
  for (const needle of [...ids, ...publics, "1345", s.account]) assert.ok(!text.includes(needle), `alert text carries ${needle}`);
});

test("S1: a job resubmitted days after the payment is aged from the resubmission, not from the payment", async () => {
  const s = setup();
  const lim = R.thresholds(s.env).holdMinutes * 60 + 15 * 60;
  const o = await order(s, "in_hold", { paid_at: NOW - 5 * 86400 });
  job(s, o, "queued", NOW - 60);
  assert.equal(await firing(s, "paid_without_job"), false);
  s.db.raw.prepare("UPDATE production_jobs SET updated_at = ? WHERE order_id = ?").run(NOW - lim - 1, o);
  assert.equal(await firing(s, "paid_without_job"), true, "still queued after the hold and 15 minutes");
});

test("S5: a failed run counts for an open order, not for a finished one", async () => {
  const s = setup();
  for (const st of ["delivered", "cancelled", "refunded"]) workflowFailed(s, await order(s, st));
  assert.equal(await firing(s, "workflow_errored"), false);
  workflowFailed(s, await order(s, "in_production"));
  assert.equal(await firing(s, "workflow_errored"), true);
  assert.equal((await sample(s, "workflow_errored")).count, 1);
});

test("every order rule links to a queue the workbench and its API have", async () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const api = JSON.parse(/const QUEUES = (\[[^\]]+\])/.exec(read("src/admin/orders.ts"))[1]);
  const ui = [.../const QUEUES: [^=]+= \[([\s\S]*?)\n\];/.exec(read("client/admin.ts"))[1].matchAll(/\["([a-z_]+)",/g)].map((m) => m[1]);
  assert.ok(api.length > 1 && ui.length > 1);
  for (const r of R.RULES) {
    if (r.queue === "/health/ops") continue;
    const q = /^\/admin\/orders\/\?queue=([a-z_]+)$/.exec(r.queue)?.[1];
    assert.ok(api.includes(q) && ui.includes(q), `${r.code} links to ${r.queue}`);
  }
});

test("signed events: refund.failed raises R1 with the number of orders in refund_failed, charge.dispute.created raises R3 with the due date", async () => {
  const W = await loadCommerceWorker();
  const pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
  const quiet = (fn) => captureLogs(fn);
  const evaluate = async (t) => {
    const start = R.mockAlerts.length;
    await quiet(() => R.evaluateAlerts({ ...t.env, ALERT_MOCK: "1" }, Math.floor(Date.now() / 1000)));
    return Object.fromEntries(R.mockAlerts.slice(start).map((a) => [a.fields.rule, a]));
  };

  const a = await paidOrder({ env: { ALERT_MOCK: "1" } });
  assert.deepEqual(Object.keys(await evaluate(a)).filter((id) => ["refund_failed", "dispute_opened"].includes(id)), [], "quiet before the events");
  const pi = a.db.q("SELECT payment_intent_id AS pi, captured_minor AS m FROM orders WHERE id = ?", a.orderId)[0];
  for (const to of ["cancel_requested", "cancelled"]) assert.equal(await W.advanceOrderStatus(a.env, a.orderId, to, { kind: to === "cancelled" ? "system" : "customer" }), "moved");
  const r = await W.requestRefund(a.env, { orderId: a.orderId, amountMinor: pi.m, reason: "cancelled", requestedBy: "system" });
  pay.setRefund(r.provider_refund_id, "failed", "lost_or_stolen_card");
  await quiet(() => deliver(a, "refund.failed", r.provider_refund_id));
  const r1 = (await evaluate(a)).refund_failed;
  assert.equal(r1.severity, "page");
  assert.equal(r1.fields.count, a.db.q("SELECT COUNT(*) AS n FROM orders WHERE status = 'refund_failed'")[0].n);
  assert.equal(r1.fields.count, 1);

  const b = await paidOrder({ env: { ALERT_MOCK: "1" } });
  const intent = b.db.q("SELECT payment_intent_id AS pi, captured_minor AS m FROM orders WHERE id = ?", b.orderId)[0];
  const d = pay.dispute(intent.pi, { amountMinor: intent.m });
  await quiet(() => deliver(b, "charge.dispute.created", d.id));
  const r3 = (await evaluate(b)).dispute_opened;
  assert.equal(r3.severity, "page");
  assert.equal(r3.fields.count, 1);
  assert.ok(Number.isInteger(r3.fields.due_in_h) && r3.fields.due_in_h > 0, JSON.stringify(r3.fields));
  assert.equal(r3.fields.queue, "/admin/orders/?queue=disputed");
});

test("S1 follows ORDER_HOLD_MINUTES, the hold the Workflow sleeps for, with 15 minutes on top", async () => {
  const limit = (over) => byId.paid_without_job.test.limitSeconds(setup(over).T);
  assert.equal(limit({}), 60 * 60, "45-minute default");
  assert.equal(limit({ ORDER_HOLD_MINUTES: "60" }), 75 * 60);
  assert.equal(limit({ ORDER_HOLD_MINUTES: "0" }), 15 * 60);
});

test("rules about something that stays open for days remind daily", () => {
  for (const id of ["paid_unfulfillable", "dispute_opened"]) {
    let row = R.step(byId[id], undefined, { firing: true, count: 1 }, NOW).next;
    const at = (s) => R.step(byId[id], row, { firing: true, count: 1 }, NOW + s).action;
    assert.equal(at(3600), null, id);
    assert.equal(at(86400), "remind", id);
  }
});
