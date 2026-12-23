// Ops alert rules, state machine, /health/ops (REL-604b #81).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule, loadWorker, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import * as S from "./leak/sentinels.mjs";
import { insideWindow } from "./helpers/clock.mjs";

const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
const A = await loadModule("src/lib/alerts.ts", "alerts");
const O = await loadModule("src/db/ops.ts", "ops");
const H = await loadModule("src/lib/healthOps.ts", "healthOps");

const T = { holdMinutes: 45, productionSlaDays: 10, refundPendingHours: 48 };
const NOW = 1_900_000_000; // fixed clock, unix seconds

const byId = Object.fromEntries(R.RULES.map((r) => [r.id, r]));

test("the rule set is the one in the issue (W1–W5, S1–S6, R1–R3) plus registered platform rules, unique ids", () => {
  assert.deepEqual(R.RULES.map((r) => r.code), ["W1", "W2", "W3", "W4", "W5", "S1", "S2", "S3", "S4", "S5", "S6", "R1", "R2", "R3", "B1", "T1"]);
  assert.equal(new Set(R.RULES.map((r) => r.id)).size, R.RULES.length);
  for (const r of R.RULES) assert.match(r.id, /^[a-z_]+$/);
});

test("every rule fires at its threshold and stays clear just below it", () => {
  for (const rule of R.RULES) {
    if (rule.test.kind === "count") {
      const n = rule.test.threshold;
      assert.equal(R.judge(rule, { count: n }, T).firing, true, `${rule.code} at ${n}`);
      assert.equal(R.judge(rule, { count: n - 1 }, T).firing, false, `${rule.code} at ${n - 1}`);
    } else {
      const lim = rule.test.limitSeconds(T);
      const at = R.judge(rule, { ages: [lim + 1, 5] }, T);
      assert.equal(at.firing, true, `${rule.code} at ${lim + 1}s`);
      assert.equal(at.count, 1);
      assert.equal(at.oldest_age_s, lim + 1);
      assert.equal(R.judge(rule, { ages: [lim] }, T).firing, false, `${rule.code} at exactly ${lim}s`);
    }
  }
});

test("age limits follow the configured thresholds", () => {
  assert.equal(byId.paid_without_job.test.limitSeconds(T), (45 + 15) * 60);
  assert.equal(byId.job_stuck_submitting.test.limitSeconds(T), 600);
  assert.equal(byId.production_overdue.test.limitSeconds({ ...T, productionSlaDays: 7 }), 7 * 86400);
  assert.equal(byId.refund_pending_long.test.limitSeconds({ ...T, refundPendingHours: 2 }), 7200);
  const env = makeEnv({ PRODUCTION_SLA_DAYS: "12", REFUND_PENDING_HOURS: "junk" });
  assert.deepEqual(R.thresholds(env), { holdMinutes: 45, productionSlaDays: 12, refundPendingHours: 48 });
});

function holding(counts) {
  // A collector that replays `counts` one evaluation at a time.
  let i = 0;
  return async () => ({ count: counts[Math.min(i++, counts.length - 1)] });
}

test("a condition held over six evaluations alerts once and reminds once; clearing sends one resolved", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const start = R.mockAlerts.length;
  const c = { refund_failed: holding([2, 2, 2, 2, 2, 2, 0, 0]) };
  for (let k = 0; k < 8; k++) await captureLogs(() => R.evaluateAlerts(env, NOW + k * 300, c));
  const sent = R.mockAlerts.slice(start).filter((a) => a.key === "rule:refund_failed");
  assert.deepEqual(sent.map((a) => a.summary), ["rule_firing", "rule_reminder", "rule_resolved"]);
  assert.equal(sent[0].fields.count, 2);
  assert.equal(sent[0].fields.queue, "/admin/orders/?queue=refund_failed");
  assert.equal(sent[2].fields.firing_for_s, 6 * 300);
  const row = env.CONSUMER_DB.q("SELECT * FROM alert_state WHERE rule = 'refund_failed'")[0];
  assert.equal(row.state, "clear");
  assert.equal(row.last_cleared_at, NOW + 6 * 300);
});

test("warn rules remind after an hour, not after 15 minutes", () => {
  const rule = byId.webhook_signature_failures;
  let s;
  const acts = [];
  for (let k = 0; k <= 12; k++) {
    const r = R.step(rule, s, { firing: true, count: 3 }, NOW + k * 300);
    s = r.next;
    acts.push(r.action);
  }
  assert.deepEqual(acts.filter(Boolean), ["fire", "remind"]);
  assert.equal(acts.indexOf("remind"), 12);
});

test("alert bodies carry no personal or sentinel value and only allow-listed fields", async () => {
  const env = makeEnv({ ALERT_MOCK: "1", ENVIRONMENT: "staging" });
  const start = R.mockAlerts.length;
  const poison = { email: "zz-sentinel@example.invalid", name: S.DEVICE_LABEL, order_number: "GA-ZZ-SENTINEL", amount: S.SAMPLE_VALUE, window_start: S.WINDOW_START };
  const collectors = Object.fromEntries(
    R.RULES.map((r) => [r.id, async () => (r.test.kind === "count" ? { count: r.test.threshold + 1, due_in_h: 72, ...poison } : { ages: [r.test.limitSeconds(T) + 60], ...poison })]),
  );
  const { result, lines } = await captureLogs(() => R.evaluateAlerts(env, NOW, collectors));
  assert.equal(result.fired.length, R.RULES.length);
  const sent = R.mockAlerts.slice(start);
  assert.equal(sent.length, R.RULES.length);
  const allowed = new Set(["rule", "code", "count", "queue", "oldest_age_s", "due_in_h", "firing_for_s"]);
  for (const a of sent) for (const k of Object.keys(a.fields)) assert.ok(allowed.has(k), `field ${k} in ${a.key}`);
  const text = JSON.stringify(sent) + sent.map((a) => R.alertText(a, env)).join("\n") + lines.join("\n");
  for (const needle of ["zz-sentinel@", S.DEVICE_LABEL, "GA-ZZ-SENTINEL", String(S.SAMPLE_VALUE), String(S.WINDOW_START)]) {
    assert.ok(!text.includes(needle), `leaked ${needle}`);
  }
  assert.match(R.alertText(sent.find((a) => a.key === "rule:dispute_opened"), env), /due_in_h: `72`/);
});

test("rules whose tables do not exist yet report unavailable and send nothing", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const start = R.mockAlerts.length;
  const { result } = await captureLogs(() => R.evaluateAlerts(env, NOW));
  const pending = R.RULES.filter((r) => "pending" in r.source || "enabledBy" in r.source).map((r) => r.id);
  assert.deepEqual(result.unavailable.sort(), pending.sort());
  assert.deepEqual(result.fired, []);
  assert.equal(R.mockAlerts.length, start);
  assert.equal(env.CONSUMER_DB.q("SELECT last_ok_at FROM ops_heartbeats WHERE name='alert_eval'")[0].last_ok_at, NOW);
});

test("W1 reads ops_counters over its 10-minute window", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const db = env.CONSUMER_DB;
  await O.bumpCounter(db, "webhook_sig_fail", NOW - 900); // outside the window
  await O.bumpCounter(db, "webhook_sig_fail", NOW - 300);
  await O.bumpCounter(db, "webhook_sig_fail", NOW - 60);
  let { result } = await captureLogs(() => R.evaluateAlerts(env, NOW));
  assert.ok(!result.firing.includes("webhook_signature_failures"), "2 in window: clear");
  await O.bumpCounter(db, "webhook_sig_fail", NOW);
  ({ result } = await captureLogs(() => R.evaluateAlerts(env, NOW + 1)));
  assert.ok(result.fired.includes("webhook_signature_failures"), "3 in window: fires");
  await O.pruneCounters(db, NOW + 49 * 3600);
  assert.equal(db.count("ops_counters"), 0);
});

test("S6 fires for a producer that reported and then went quiet", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  await O.beat(env.CONSUMER_DB, "backup", NOW - 27 * 3600);
  await O.beat(env.CONSUMER_DB, "sweeper", NOW - 60);
  const { result } = await captureLogs(() => R.evaluateAlerts(env, NOW));
  assert.ok(result.fired.includes("heartbeat_stale"));
  const a = R.mockAlerts.findLast((x) => x.key === "rule:heartbeat_stale");
  assert.equal(a.fields.count, 1);
  assert.equal(a.fields.oldest_age_s, 27 * 3600);
});

test("ALERT_RULES_DISABLED skips a rule; a KV mute evaluates but does not send", async () => {
  const env = makeEnv({ ALERT_MOCK: "1", ALERT_RULES_DISABLED: "refund_failed, dispute_opened" });
  await env.RATE_LIMIT.put("alert:mute:paid_unfulfillable", "1");
  const start = R.mockAlerts.length;
  const c = { refund_failed: async () => ({ count: 5 }), paid_unfulfillable: async () => ({ count: 1 }) };
  const { result, lines } = await captureLogs(() => R.evaluateAlerts(env, NOW, c));
  assert.deepEqual(result.disabled.sort(), ["dispute_opened", "refund_failed"]);
  assert.deepEqual(result.fired, ["paid_unfulfillable"]);
  assert.equal(R.mockAlerts.length, start);
  assert.ok(lines.some((l) => l.includes('"alert":"rule:paid_unfulfillable"') && l.includes('"result":"muted"')));
});

test("a collector that throws is reported, the others still run, and the heartbeat is written", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const c = {
    refund_failed: async () => {
      throw new Error("boom zz-sentinel@example.invalid");
    },
    dispute_opened: async () => ({ count: 1, due_in_h: 100 }),
  };
  const { result, lines } = await captureLogs(() => R.evaluateAlerts(env, NOW, c));
  assert.deepEqual(result.failed, ["refund_failed"]);
  assert.deepEqual(result.fired, ["dispute_opened"]);
  assert.ok(!lines.join("\n").includes("zz-sentinel"));
  assert.equal(env.CONSUMER_DB.count("ops_heartbeats"), 1);
});

test("alertEvalTick runs on every fifth minute only", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const base = Math.floor(NOW / 300) * 300 * 1000;
  assert.equal(await R.alertEvalTick(env, base + 60_000), "skipped");
  const { result } = await captureLogs(() => R.alertEvalTick(env, base));
  assert.notEqual(result, "skipped");
});

test("GET /health/ops: 503 when the sweeper heartbeat is older than 15 minutes, 200 otherwise; body is {ok} only", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = caller(worker, env);
  const now = () => Math.floor(Date.now() / 1000);

  let r = await call("GET", "/health/ops", { origin: null });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { ok: false });

  await O.beat(env.CONSUMER_DB, "alert_eval", now() - 60);
  await O.beat(env.CONSUMER_DB, "sweeper", now() - 16 * 60);
  r = await call("GET", "/health/ops", { origin: null });
  assert.equal(r.status, 503);

  await O.beat(env.CONSUMER_DB, "sweeper", now() - 14 * 60);
  r = await call("GET", "/health/ops", { origin: null });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.deepEqual(Object.keys(r.json), ["ok"]);
  assert.equal(r.headers.get("cache-control"), "no-store");

  // Injected clock, through the handler factory.
  assert.equal(await H.opsHealthy(env, now() + 30), true);
  assert.equal(await H.opsHealthy(env, now() + 2 * 60), false); // sweeper now 16 min old
  assert.equal(await H.opsHealthy(env, now() + 60 * 60), false);
  assert.equal(await H.opsHealthy({ ...env, CONSUMER_DB: undefined }, now()), false);
});

test("GET /health/ops is rate limited per IP", () => insideWindow(async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = caller(worker, env);
  let last;
  for (let i = 0; i <= H.HEALTH_OPS_PER_MINUTE; i++) last = await call("GET", "/health/ops", { origin: null, ip: "203.0.113.9" });
  assert.equal(last.status, 429);
  assert.equal((await call("GET", "/health/ops", { origin: null, ip: "198.51.100.1" })).status, 503);
}));
