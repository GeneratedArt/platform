#!/usr/bin/env node
// Local rehearsal of the REL-604b (#81) alert drill: the real rules, the real
// `* * * * *` cron and the mock alert sink in `wrangler dev`, with synthetic
// signals planted in local D1. Nothing remote; no real channel.
//
//   node scripts/alert_rehearsal_local.mjs STATE_DIR [--record docs/release/alert-rehearsal-local.md]
//
// Rules with a live source on this tree are driven through the whole cycle:
//   W1 webhook_signature_failures, W2 webhook_handler_errors,
//   W5 supplier_callback_errors (counters), S6 heartbeat_stale (sweeper
//   heartbeat 20 min old), B1 backup_missing (BACKUP_ENABLED=1, no backup),
//   W3 sweeper_repaired_paid_claim (a sweeper run that repaired one claim).
// The other table rules read the real, empty tables and must stay clear; their
// fire and clear cases are in test/alert.collectors*.test.mjs.
// Pass 1 fires them; pass 2 (state aged 61 min, W1 muted in KV) reminds W2,
// W5, S6, B1, W3 and mutes W1; pass 3 (signals cleared) resolves all six.
// /health/ops is 503 before and 200 after. A rule without a store (S5) must
// report `unavailable`.
//
// The evaluator runs on every fifth wall-clock minute (EVAL_EVERY_MINUTES), so
// a run takes up to ~15 minutes.

import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const API = resolve(new URL("..", import.meta.url).pathname);
const [stateArg, ...rest] = process.argv.slice(2);
if (!stateArg) {
  console.error("usage: alert_rehearsal_local.mjs STATE_DIR [--record FILE]");
  process.exit(2);
}
const STATE = resolve(stateArg);
const RECORD = rest[0] === "--record" ? resolve(rest[1]) : null;
const PORT = Number(process.env.REHEARSAL_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;
const PERSIST = join(STATE, "wrangler-state");
const LOG = join(STATE, "wrangler-dev.log");
const W = join(API, "node_modules/.bin/wrangler");
mkdirSync(STATE, { recursive: true });

const LIVE = ["webhook_signature_failures", "webhook_handler_errors", "supplier_callback_errors", "heartbeat_stale", "backup_missing", "sweeper_repaired_paid_claim"];
// Table rules with no synthetic order planted: evaluated, and clear.
const CLEAR = ["paid_unfulfillable", "paid_without_job", "job_stuck_submitting", "production_overdue", "needs_attention_stale", "refund_failed", "refund_pending_long", "dispute_opened"];
const PENDING = ["workflow_errored"];

const wr = (args) => execFileSync(W, args, { cwd: API, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
const sql = (command) => wr(["d1", "execute", "CONSUMER_DB", "--local", "--persist-to", PERSIST, "--json", "--command", command]);
const rows = (command) => JSON.parse(sql(command))[0].results;
const now = () => Math.floor(Date.now() / 1000);
const steps = [];
const check = (name, ok, detail = "") => {
  steps.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};

// .dev.vars: the CI mocks plus BACKUP_ENABLED; refuses to replace a developer's file.
const devVars = join(API, ".dev.vars");
if (existsSync(devVars) && process.env.FORCE !== "1") {
  console.error("alert_rehearsal_local: .dev.vars exists; refusing to overwrite (FORCE=1 to replace)");
  process.exit(1);
}
execFileSync("bash", [join(API, "../../scripts/ci_dev_vars.sh"), devVars], { env: { ...process.env, FORCE: "1" }, stdio: "ignore" });
writeFileSync(devVars, readFileSync(devVars, "utf8") + "ENVIRONMENT=dev\nBACKUP_ENABLED=1\n");

wr(["d1", "migrations", "apply", "DB", "--local", "--persist-to", PERSIST]);
wr(["d1", "migrations", "apply", "CONSUMER_DB", "--local", "--persist-to", PERSIST]);

const dev = spawn(W, ["dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", PERSIST, "--test-scheduled"], {
  cwd: API,
  env: { ...process.env, CI: "1" },
  stdio: ["ignore", openSync(LOG, "w"), openSync(LOG, "a")],
});
const stop = () => dev.kill("SIGTERM");
process.on("exit", stop);

async function up() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {}
    await wait(1000);
  }
  throw new Error("wrangler dev did not answer /health");
}

// Waits for the next minute where the evaluator runs, then fires the cron.
async function evalPass(label) {
  const t = Date.now();
  const nextMin = Math.ceil(t / 60000 + 0.001);
  let m = nextMin;
  while (m % 5 !== 0) m++;
  const ms = m * 60000 - t + 3000;
  console.log(`… ${label}: waiting ${Math.round(ms / 1000)} s for the next evaluator minute`);
  await wait(ms);
  const before = readFileSync(LOG, "utf8").length;
  const r = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  if (!r.ok) throw new Error(`scheduled ${r.status}`);
  await wait(4000);
  const lines = readFileSync(LOG, "utf8").slice(before).replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const json = lines.flatMap((l) => {
    const i = l.indexOf("{");
    try {
      return i >= 0 ? [JSON.parse(l.slice(i))] : [];
    } catch {
      return [];
    }
  });
  const summary = json.filter((j) => j.msg === "alert_eval").at(-1) ?? null;
  const alerts = json.filter((j) => j.msg === "alert").map((j) => ({ alert: j.alert, result: j.result }));
  const state = Object.fromEntries(rows("SELECT rule, state, last_fired_at FROM alert_state").map((r) => [r.rule, r]));
  return { summary, alerts, state };
}

const sent = (p, rule) => p.alerts.some((a) => a.alert === `rule:${rule}` && a.result === "sent");
const muted = (p, rule) => p.alerts.some((a) => a.alert === `rule:${rule}` && a.result === "muted");

try {
  await up();
  // Plant: three signature failures, one handler error, three supplier
  // callback errors in the current minute; a sweeper heartbeat 20 min old;
  // no backup heartbeat.
  const t = now();
  const bucket = Math.floor(t / 60);
  sql(
    `INSERT INTO ops_counters (kind, bucket_min, count) VALUES ('webhook_sig_fail', ${bucket}, 3), ('webhook_handler_error', ${bucket}, 1), ('supplier_callback_error', ${bucket}, 3);` +
      ` INSERT OR REPLACE INTO ops_heartbeats (name, last_ok_at) VALUES ('sweeper', ${t - 20 * 60});` +
      ` INSERT INTO sweeper_runs (id, started_at, unclaimed_repaired) VALUES ('sw_rehearsal', ${t}, 1);`,
  );
  const h0 = await fetch(`${BASE}/health/ops`);
  check("/health/ops is 503 with a stale sweeper and no evaluator heartbeat", h0.status === 503, `status ${h0.status}`);

  // Pass 1: fire.
  const p1 = await evalPass("pass 1 (fire)");
  check("pass 1: the evaluator ran", p1.summary?.ok === true, JSON.stringify(p1.summary && { fired: p1.summary.fired, unavailable: p1.summary.unavailable }));
  for (const r of LIVE) check(`pass 1: ${r} fires and is sent to the mock sink`, p1.state[r]?.state === "firing" && sent(p1, r));
  check(`pass 1: the ${PENDING.length} rule(s) without a store report unavailable`, p1.summary?.unavailable === PENDING.length, `unavailable ${p1.summary?.unavailable}`);
  for (const r of PENDING) check(`pass 1: ${r} has no state`, !p1.state[r]);

  for (const r of CLEAR) check(`pass 1: ${r} is evaluated and clear`, p1.state[r]?.state !== "firing" && !sent(p1, r));

  // Pass 2: remind, with W1 muted. Age every firing rule's last send by 61 min
  // (past both reminder intervals) and re-plant the counters for the window.
  const t2 = now();
  sql(
    `UPDATE alert_state SET last_fired_at = last_fired_at - 3660 WHERE state = 'firing';` +
      ` INSERT OR REPLACE INTO ops_counters (kind, bucket_min, count) VALUES ('webhook_sig_fail', ${Math.floor(t2 / 60) + 4}, 3), ('webhook_handler_error', ${Math.floor(t2 / 60) + 4}, 1), ('supplier_callback_error', ${Math.floor(t2 / 60) + 4}, 3);`,
  );
  wr(["kv", "key", "put", "--binding", "RATE_LIMIT", "--local", "--persist-to", PERSIST, "alert:mute:webhook_signature_failures", "1"]);
  const p2 = await evalPass("pass 2 (remind, W1 muted)");
  for (const r of LIVE.filter((x) => x !== "webhook_signature_failures")) check(`pass 2: ${r} reminds`, sent(p2, r) && p2.state[r]?.state === "firing");
  check("pass 2: webhook_signature_failures is muted, still firing, not sent", muted(p2, "webhook_signature_failures") && !sent(p2, "webhook_signature_failures") && p2.state.webhook_signature_failures?.state === "firing");

  // Pass 3: clear every signal; all six resolve. /health/ops turns 200 once
  // the sweeper and the evaluator have both beaten.
  wr(["kv", "key", "delete", "--binding", "RATE_LIMIT", "--local", "--persist-to", PERSIST, "alert:mute:webhook_signature_failures"]);
  const t3 = now();
  sql(`DELETE FROM ops_counters; DELETE FROM sweeper_runs; INSERT OR REPLACE INTO ops_heartbeats (name, last_ok_at) VALUES ('sweeper', ${t3}), ('backup', ${t3});`);
  const p3 = await evalPass("pass 3 (resolve)");
  for (const r of LIVE) check(`pass 3: ${r} resolves`, p3.state[r]?.state === "clear" && sent(p3, r));
  const h3 = await fetch(`${BASE}/health/ops`);
  check("/health/ops is 200 with fresh sweeper and evaluator heartbeats", h3.status === 200, `status ${h3.status}`);
} catch (e) {
  check("rehearsal ran to the end", false, e.message);
} finally {
  stop();
}

const failed = steps.filter((s) => !s.ok);
const commit = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: API }).toString().trim();
  } catch {
    return "unknown";
  }
})();
if (RECORD) {
  const d = new Date().toISOString().slice(0, 10);
  writeFileSync(
    RECORD,
    [
      `# Alert rehearsal, local (REL-604b #81)`,
      ``,
      `Run ${d} at commit \`${commit}\` with \`node workers/api/scripts/alert_rehearsal_local.mjs\`: \`wrangler dev\`, the real rules and cron, the mock alert sink (\`ALERT_MOCK=1\`), and synthetic signals in local D1. This is **not** the staging drill (gate G7). G7 needs the staging channel, the on-call rota and an operator; see \`docs/release/alert-runbook.md\`.`,
      ``,
      `| Step | Result |`,
      `|---|---|`,
      ...steps.map((s) => `| ${s.name} | ${s.ok ? "pass" : `**FAIL** ${s.detail}`} |`),
      ``,
      `Result: ${failed.length ? `${failed.length} step(s) failed` : "every step passed"}.`,
      ``,
    ].join("\n"),
  );
}
console.log(failed.length ? `alert rehearsal: ${failed.length} failed` : `alert rehearsal: all ${steps.length} steps passed`);
process.exit(failed.length ? 1 : 0);
