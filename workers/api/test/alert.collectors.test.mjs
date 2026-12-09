// REL-604b (GeneratedArt/platform#81): the table collectors in
// src/jobs/alertCollectors.ts, on the real consumer schema with synthetic
// orders, jobs, refunds, disputes, attention rows and sweeper runs. Each rule
// fires just over its limit and stays clear just under it; an alert body holds
// counts and ages only, never an order id, public number or amount.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, seedAccount, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrder, driveTo } from "./fixtures/commerce/builders.mjs";
import { randomBytes } from "node:crypto";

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
  assert.equal(await firing(s, "refund_failed"), false, "a failed row on an order no longer waiting on a refund is history (S07, #238)");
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

test("one evaluation over seeded rows fires each table rule; only S5 and B1 stay unavailable; bodies carry no identifier", async () => {
  const s = setup();
  const lim = (id) => byId[id].test.limitSeconds(s.T);
  const ids = [];
  const keep = async (st, cols) => { const o = await order(s, st, cols); ids.push(o); return o; };
  await keep("paid_unfulfillable");
  job(s, await keep("paid", { paid_at: NOW - lim("paid_without_job") - 60 }), "queued", NOW - lim("paid_without_job") - 60);
  job(s, await keep("paid"), "submitting", NOW - lim("job_stuck_submitting") - 60);
  job(s, await keep("paid"), "in_production", NOW - lim("production_overdue") - 60);
  s.db.raw.prepare(`INSERT INTO order_attention (id, order_id, reason, opened_at, deadline_at) VALUES (?, ?, 'other', ?, ?)`).run(rid("at"), await keep("paid"), NOW - lim("needs_attention_stale") - 60, NOW);
  const r = await keep("refund_failed");
  refund(s, r, "failed", NOW - 10);
  refund(s, r, "pending", NOW - lim("refund_pending_long") - 60);
  s.db.raw.prepare(`INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, due_by, opened_at, updated_at) VALUES (?, ?, 'pi', 1345, 'EUR', 'needs_response', ?, ?, ?)`).run(rid("dp"), await keep("paid"), NOW + 5 * 3600, NOW, NOW);
  s.db.raw.prepare("INSERT INTO sweeper_runs (id, started_at, unclaimed_repaired) VALUES (?, ?, 2)").run(rid("sw"), NOW - 60);

  const start = R.mockAlerts.length;
  const { result, lines } = await captureLogs(() => R.evaluateAlerts(s.env, NOW));
  const tableRules = R.RULES.filter((x) => "table" in x.source).map((x) => x.id).sort();
  assert.deepEqual(result.fired.filter((id) => tableRules.includes(id)).sort(), tableRules);
  assert.deepEqual(result.unavailable.sort(), ["backup_missing", "workflow_errored"]);
  assert.deepEqual(result.failed, []);
  const sent = R.mockAlerts.slice(start);
  const text = JSON.stringify(sent) + sent.map((a) => R.alertText(a, s.env)).join("\n") + lines.join("\n");
  const publics = s.db.q("SELECT public_number FROM orders").map((x) => x.public_number);
  for (const needle of [...ids, ...publics, "1345", s.account]) assert.ok(!text.includes(needle), `alert text carries ${needle}`);
});
