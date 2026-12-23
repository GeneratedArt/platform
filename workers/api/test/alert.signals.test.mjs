// #81: the signals behind the alert rules are produced by the real routes and
// jobs. The rule tests plant counters and heartbeats; here nothing is planted.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { loadModule } from "./helpers/app.mjs";

const W = await loadCommerceWorker();
const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const O = await loadModule("src/db/ops.ts", "ops");
const ENV = { ALERT_MOCK: "1" };
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const nowS = () => Math.floor(Date.now() / 1000);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const fired = (t) => quiet(() => R.evaluateAlerts(t.env, nowS())).then((r) => r.fired);
const counted = (t, kind) => t.db.q("SELECT COALESCE(SUM(count), 0) n FROM ops_counters WHERE kind = ?", kind)[0].n;
const post = (t, path, body, headers = {}) => quiet(() => t.call("POST", path, { origin: null, body, headers }));
const HOOK = "/v1/webhooks/payments";
const beatOf = (t, name) => t.db.q("SELECT last_ok_at FROM ops_heartbeats WHERE name = ?", name)[0]?.last_ok_at;

test("W1: rejected payment signatures are counted, and the third one fires the rule", async () => {
  const t = await paidOrder({ env: ENV });
  for (let i = 0; i < 2; i++) assert.equal((await post(t, HOOK, "{}", { "Stripe-Signature": `t=${nowS()},v1=${"0".repeat(64)}` })).status, 400);
  assert.ok(!(await fired(t)).includes("webhook_signature_failures"));
  assert.equal((await post(t, HOOK, "{}")).status, 400);
  assert.equal(counted(t, "webhook_sig_fail"), 3);
  assert.ok((await fired(t)).includes("webhook_signature_failures"));
  assert.equal(counted(t, "webhook_handler_error"), 0);
});

test("W2: a delivery the handler could not process fires the rule; an accepted one counts nothing", async () => {
  const t = await paidOrder({ deliver: false, env: ENV });
  const real = W.FakePayments.prototype.retrieveSession;
  W.FakePayments.prototype.retrieveSession = async () => { throw new Error("provider down"); };
  try {
    await quiet(() => t.deliverWebhook().catch(() => {}));
  } finally {
    W.FakePayments.prototype.retrieveSession = real;
  }
  assert.equal(counted(t, "webhook_handler_error"), 1);
  assert.ok((await fired(t)).includes("webhook_handler_errors"));
  await quiet(() => t.deliverWebhook());
  assert.equal(counted(t, "webhook_handler_error"), 1);
  assert.equal(counted(t, "webhook_sig_fail"), 0);
});

test("W2: a missing webhook secret counts once checkout is on, and not before", async () => {
  const t = await paidOrder({ env: ENV });
  delete t.env.STRIPE_WEBHOOK_SECRET;
  t.env.CHECKOUT_ENABLED = "0";
  assert.equal((await post(t, HOOK, "{}")).status, 503);
  assert.equal(counted(t, "webhook_handler_error"), 0);
  t.env.CHECKOUT_ENABLED = "1";
  assert.equal((await post(t, HOOK, "{}")).status, 503);
  assert.equal(counted(t, "webhook_handler_error"), 1);
});

test("W5: supplier callbacks whose re-fetch fails are counted; an unknown token is not", async () => {
  const t = await paidOrder({ env: ENV });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h + 1));
  const so = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
  const path = new URL(sup.orders.get(so).payload.callback_url).pathname;
  assert.equal((await post(t, "/v1/webhooks/supplier/" + "A".repeat(43), "{}")).status, 404);
  sup.orders.delete(so);
  for (let i = 0; i < 3; i++) {
    t.env.RATE_LIMIT.map.clear(); // past the 30 s throttle
    assert.ok((await post(t, path, "{}")).status >= 500);
  }
  assert.equal(counted(t, "supplier_callback_error"), 3);
  assert.ok((await fired(t)).includes("supplier_callback_errors"));
});

test("a counter that cannot be written changes no answer, and a bucket stops growing at its limit", async () => {
  const t = await paidOrder({ env: ENV });
  await O.bumpCounter(t.db, "webhook_sig_fail", nowS(), O.COUNTER_BUCKET_MAX);
  await O.bumpCounter(t.db, "webhook_sig_fail", nowS());
  assert.ok(counted(t, "webhook_sig_fail") <= O.COUNTER_BUCKET_MAX + 1);
  t.db.raw.exec("DROP TABLE ops_counters");
  assert.equal((await post(t, HOOK, "{}")).status, 400);
});

test("the sweeper's cron beats, so /health/ops turns 200; switched off, it does not", async () => {
  const t = await paidOrder({ env: ENV });
  const health = async () => (await quiet(() => t.call("GET", "/health/ops", { origin: null }))).status;
  await quiet(() => R.evaluateAlerts(t.env, nowS()));
  await quiet(() => W.JOBS["*/5 * * * *"].sweeper({ ...t.env, SWEEP_ENABLED: "0" }));
  assert.equal(beatOf(t, "sweeper"), undefined);
  assert.equal(await health(), 503);
  await quiet(() => W.JOBS["*/5 * * * *"].sweeper(t.env));
  assert.ok(nowS() - beatOf(t, "sweeper") < 60);
  assert.equal(await health(), 200);
});

test("ledger match and retention beat when they finish, not when they are off", async () => {
  const t = await paidOrder({ env: ENV });
  const daily = W.JOBS["0 4 * * *"];
  await quiet(async () => { await daily.ledger_match(t.env); await daily.consumer_retention(t.env); });
  assert.equal(beatOf(t, "ledger_match"), undefined);
  assert.equal(beatOf(t, "retention"), undefined);
  const on = { ...t.env, LEDGER_MATCH_ENABLED: "1", RETENTION_ENABLED: "1" };
  await quiet(async () => { await daily.ledger_match(on); await daily.consumer_retention(on); });
  const run = t.db.q("SELECT state FROM ledger_runs")[0];
  assert.equal(run.state, "ok");
  assert.ok(beatOf(t, "ledger_match"));
  assert.ok(beatOf(t, "retention"));
  // The retention clock a caller passes still reaches the job; the beat stays on the real one.
  const later = nowS() + 90 * 86400;
  await quiet(() => daily.consumer_retention(on, later));
  assert.equal(t.db.q("SELECT COUNT(*) n FROM retention_runs WHERE started_at = ?", later)[0].n, 1);
  assert.ok(beatOf(t, "retention") < later);
});

test("retention that is on but does not succeed pages from the first day; a dry run or switched off does not", async () => {
  const t = await paidOrder({ env: ENV });
  const run = (env) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(env));
  const evaluate = (env, at = nowS()) => quiet(() => R.evaluateAlerts(env, at));
  const on = { ...t.env, RETENTION_ENABLED: "1" };
  const dry = { ...on, RETENTION_DRY_RUN: "1" };

  await run(dry);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM retention_runs WHERE dry_run = 1")[0].n, 1);
  assert.equal(beatOf(t, "retention"), undefined, "a dry run deletes nothing, so it is not a heartbeat");
  for (const env of [t.env, dry]) assert.ok((await evaluate(env)).unavailable.includes("retention_missing"));

  // One rule fails: the run ends, but it is not a success.
  t.db.raw.exec("ALTER TABLE order_lookups RENAME TO order_lookups_gone");
  await run(on);
  assert.equal(t.db.q("SELECT errors FROM retention_runs WHERE dry_run = 0")[0].errors, 1);
  assert.equal(beatOf(t, "retention"), undefined);
  assert.ok((await evaluate(on)).fired.includes("retention_missing"));

  t.db.raw.exec("ALTER TABLE order_lookups_gone RENAME TO order_lookups");
  await run(on);
  assert.ok((await evaluate(on, nowS() + 1)).resolved.includes("retention_missing"));
  // Left in dry run afterwards: the general stale rule notices after 26 hours.
  assert.ok((await evaluate(dry, nowS() + 27 * 3600)).firing.includes("heartbeat_stale"));
});
