// REL-604b (GeneratedArt/platform#81): the table rules staged the way S07's
// staging checklist on #238 describes, locally and with synthetic rows only.
// Each case creates the failure, runs one evaluation (the rule fires once and
// alert_state turns firing), repairs it the way production does, and runs a
// second evaluation (the rule resolves and alert_state turns clear). S1 and R1
// use the real paid flow (quote -> order -> fake payment -> signed webhook ->
// claim), because the claim inserts the production job with the payment, and a
// failed refund row stays failed after an operator recovers the order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { loadModule } from "./helpers/app.mjs";
import { captureLogs, makeEnv, seedAccount } from "./helpers/env.mjs";
import { commerceDb, driveTo, paidOrder, seedOrder } from "./fixtures/commerce/builders.mjs";

const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const ST = await loadModule("src/orders/state.ts", "orderState");
const byId = Object.fromEntries(R.RULES.map((r) => [r.id, r]));
const rid = (p) => `${p}_${randomBytes(5).toString("hex")}`;
const lim = (env, id) => byId[id].test.limitSeconds(R.thresholds(env));
const stateOf = (db, id) => db.raw.prepare("SELECT state, first_seen_at, last_cleared_at FROM alert_state WHERE rule = ?").get(id);

/** Two evaluations, before and after the repair, for one rule. */
async function staged(env, db, id, { at, repair, after = at }) {
  const sent0 = R.mockAlerts.length;
  const one = await captureLogs(() => R.evaluateAlerts(env, at));
  assert.ok(one.result.fired.includes(id), `${id}: fires (${JSON.stringify(one.result)})`);
  assert.equal(stateOf(db, id).state, "firing", `${id}: alert_state firing`);
  await repair();
  const two = await captureLogs(() => R.evaluateAlerts(env, after));
  assert.ok(two.result.resolved.includes(id), `${id}: resolves after the repair (${JSON.stringify(two.result)})`);
  const st = stateOf(db, id);
  assert.equal(st.state, "clear", `${id}: alert_state clear`);
  assert.equal(st.last_cleared_at, after);
  const mine = R.mockAlerts.slice(sent0).filter((a) => a.key === `rule:${id}`);
  assert.equal(mine.length, 2, `${id}: one fire and one resolve message`);
  return { lines: [...one.lines, ...two.lines], sent: mine };
}

function plain() {
  const db = commerceDb({ withProofs: false });
  const env = makeEnv({ CONSUMER_DB: db, ALERT_MOCK: "1" });
  return { db, env, account: seedAccount(db) };
}
async function order(s, status) {
  const { orderId } = await seedOrder(s.db, s.account);
  if (status !== "awaiting_payment") await driveTo(s.db, orderId, status);
  return orderId;
}
/** One audited transition, the way production moves an order (the guard trigger refuses a raw update). */
async function move(db, orderId, to, kind, now) {
  const o = db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(orderId);
  await db.batch(ST.transitionStatements(db, { orderId, from: o.status, to, version: o.version, actor: { kind }, now }));
}
function job(s, orderId, state, updatedAt) {
  const id = rid("job");
  s.db.raw.prepare(
    `INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at)
     VALUES (?, ?, 1, 'original', ?, 'mock', 'system', ?, ?)`,
  ).run(id, orderId, state, updatedAt, updatedAt);
  return id;
}
function refund(s, orderId, state, createdAt) {
  const id = rid("rf");
  s.db.raw.prepare(
    `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at)
     VALUES (?, ?, ?, 1345, 100, 'EUR', 'ops', ?, ?, 'ops', ?, ?)`,
  ).run(id, orderId, rid("pi"), state, `refund:${id}`, createdAt, createdAt);
  return id;
}

test("S1 on a real paid order: the claim queues the job, so S1 fires once the hold plus 15 minutes pass, and the first move clears it", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  const o = t.db.raw.prepare("SELECT status, paid_at FROM orders WHERE id = ?").get(t.orderId);
  assert.equal(t.db.raw.prepare("SELECT state FROM production_jobs WHERE order_id = ?").get(t.orderId).state, "queued", "the claim inserted a queued job");
  const limit = lim(t.env, "paid_without_job");
  const early = await R.evaluateAlerts(t.env, o.paid_at + limit);
  assert.ok(!early.firing.includes("paid_without_job"), "not at the limit");
  await staged(t.env, t.db, "paid_without_job", {
    at: o.paid_at + limit + 1,
    repair: () => t.db.raw.prepare("UPDATE production_jobs SET state = 'submitting' WHERE order_id = ?").run(t.orderId),
  });
});

test("S1 does not fire for a held job: that is needs_attention, which S4 ages", async () => {
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  const o = t.db.raw.prepare("SELECT paid_at FROM orders WHERE id = ?").get(t.orderId);
  t.db.raw.prepare("UPDATE production_jobs SET state = 'held' WHERE order_id = ?").run(t.orderId);
  const r = await R.evaluateAlerts(t.env, o.paid_at + 30 * 86400);
  assert.ok(!r.firing.includes("paid_without_job"));
});

test("R1 counts orders waiting on a refund: an operator recording the refund clears it although the failed row stays failed", async () => {
  const s = plain();
  const o = await order(s, "refund_failed");
  refund(s, o, "failed", 1_900_000_000 - 60);
  s.db.raw.prepare("UPDATE orders SET payment_intent_id = (SELECT payment_intent_id FROM refunds WHERE order_id = orders.id) WHERE id = ?").run(o);
  await staged(s.env, s.db, "refund_failed", {
    at: 1_900_000_000,
    // refund_failed -> refunded is the operator's audited transition (#76).
    repair: () => move(s.db, o, "refunded", "ops", 1_900_000_000),
  });
  assert.equal(s.db.raw.prepare("SELECT state FROM refunds WHERE order_id = ?").get(o).state, "failed", "the failed row is history, not a page");
  // A second payment on the same order is not settled by that.
  refund(s, o, "failed", 1_900_000_000 - 30);
  assert.equal(s.db.raw.prepare("SELECT COUNT(DISTINCT payment_intent_id) AS n FROM refunds WHERE order_id = ?").get(o).n, 2);
  assert.equal((await R.collectorFor(R.RULES.find((r) => r.id === "refund_failed"))(s.env, 1_900_000_000)).count, 1);
});

test("W3, W4, S2, S3, S4, R2 and R3 each fire on their staged failure and resolve on its repair", async () => {
  const NOW = 1_900_000_000;
  const cases = [
    ["sweeper_repaired_paid_claim", (s) => {
      s.db.raw.prepare("INSERT INTO sweeper_runs (id, started_at, unclaimed_repaired) VALUES (?, ?, 1)").run(rid("sw"), NOW - 5 * 60);
      return { after: NOW - 5 * 60 + 30 * 60 + 1, repair: () => {} };
    }],
    ["paid_unfulfillable", async (s) => {
      const o = await order(s, "paid_unfulfillable");
      return { repair: () => move(s.db, o, "refund_pending", "system", NOW) };
    }],
    ["job_stuck_submitting", async (s) => {
      const j = job(s, await order(s, "paid"), "submitting", NOW - 11 * 60);
      return { repair: () => s.db.raw.prepare("UPDATE production_jobs SET state = 'submitted', updated_at = ? WHERE id = ?").run(NOW, j) };
    }],
    ["production_overdue", async (s) => {
      // An accepted job the supplier never reported in production counts too.
      const j = job(s, await order(s, "paid"), "submitted", NOW - lim(s.env, "production_overdue") - 1);
      return { repair: () => s.db.raw.prepare("UPDATE production_jobs SET state = 'shipped', updated_at = ? WHERE id = ?").run(NOW, j) };
    }],
    ["needs_attention_stale", async (s) => {
      const a = rid("at");
      s.db.raw.prepare("INSERT INTO order_attention (id, order_id, reason, opened_at, deadline_at) VALUES (?, ?, 'address', ?, ?)")
        .run(a, await order(s, "paid"), NOW - 25 * 3600, NOW + 86400);
      return { repair: () => s.db.raw.prepare("UPDATE order_attention SET resolved_at = ?, resolution = 'cleared' WHERE id = ?").run(NOW, a) };
    }],
    ["refund_pending_long", async (s) => {
      // A row whose provider call never went out stays `created`: the same refund not moving.
      const r = refund(s, await order(s, "paid"), "created", NOW - lim(s.env, "refund_pending_long") - 1);
      return { repair: () => s.db.raw.prepare("UPDATE refunds SET state = 'succeeded' WHERE id = ?").run(r) };
    }],
    ["dispute_opened", async (s) => {
      const d = rid("dp");
      s.db.raw.prepare(`INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, due_by, opened_at, updated_at) VALUES (?, ?, 'pi', 1345, 'EUR', 'needs_response', ?, ?, ?)`)
        .run(d, await order(s, "paid"), NOW + 48 * 3600, NOW, NOW);
      return { repair: () => s.db.raw.prepare("UPDATE disputes SET closed_at = ?, outcome = 'won' WHERE id = ?").run(NOW, d), check: (sent) => assert.equal(sent[0].fields.due_in_h, 48) };
    }],
  ];
  for (const [id, make] of cases) {
    const s = plain();
    const { repair, after, check } = await make(s);
    const { lines, sent } = await staged(s.env, s.db, id, { at: NOW, after: after ?? NOW, repair });
    if (check) check(sent);
    const text = JSON.stringify(sent) + lines.join("\n");
    for (const o of s.db.q("SELECT id, public_number FROM orders")) {
      assert.ok(!text.includes(o.id) && !text.includes(o.public_number), `${id}: no order identifier in the alert or logs`);
    }
    assert.ok(!text.includes("1345") && !text.includes(s.account), `${id}: no amount or account`);
  }
});

test("with production_jobs gone, S1, S2 and S3 are unavailable, never zero", async () => {
  const s = plain();
  s.db.raw.exec("ALTER TABLE production_jobs RENAME TO production_jobs_moved");
  const r = await R.evaluateAlerts(s.env, 1_900_000_000);
  for (const id of ["paid_without_job", "job_stuck_submitting", "production_overdue"]) assert.ok(r.unavailable.includes(id), id);
  assert.deepEqual(r.failed, []);
});
