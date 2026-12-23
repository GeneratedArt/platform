#!/usr/bin/env node
// Alert drill, STAGING ONLY (gate G7, REL-604b #81). Induces each condition
// with synthetic rows, waits for the rule to fire, removes the condition, waits
// for `resolved`, and writes docs/release/alert-drill-YYYY-MM-DD.md.
//
//   node scripts/alert_drill.mjs --env staging                     dry run: prints the SQL, touches nothing
//   DRILL_OPERATOR="name" DRILL_ON_CALL="name" \
//     node scripts/alert_drill.mjs --env staging --execute         runs it (10 to 20 minutes)
//   node scripts/alert_drill.mjs --env staging --cleanup drill_x   removes what an interrupted run left
//   node scripts/alert_drill.mjs --env local --persist-to DIR/wrangler-state --execute
//                                                                 the same against slice_a_local.sh (mock channel)
//
// Any other --env is refused. What it induces:
//   W1 bad signatures   three unsigned posts to the payment webhook
//   W2 handler error    one counted error, written to ops_counters: nothing outside the Worker can break
//                       the handler on demand (the count itself is tested in test/alert.signals.test.mjs)
//   S1, S5              a paid order whose workflow run failed before the supplier
//   S2                  a job left in `submitting`
//   R1, R3              an order in refund_failed; an open dispute
//   S6                  an old `ledger_match` heartbeat: the sweeper's is renewed every five minutes, and
//                       an old one would turn /health/ops to 503
// The rows hold no address, email or piece. Their ids start with the drill id.
// The script reads alert_state. Only a person can confirm that each message
// reached the channel once, so the record leaves that column open.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const DRILLED = ["webhook_signature_failures", "webhook_handler_errors", "paid_without_job", "workflow_errored", "job_stuck_submitting", "refund_failed", "dispute_opened", "heartbeat_stale"];
const DAY = 86400;
const FIRE_LIMIT_S = 6 * 60; // evaluated every five minutes
const RESOLVE_LIMIT_S = 16 * 60; // W1 and W2 count over ten minutes
const HEARTBEAT = "ledger_match";
const ID = /^drill_[0-9a-f]{12}$/;

/** Shortest legal status path; `edges` are rows of order_transitions. */
export function path(edges, from, targets) {
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const p = queue.shift();
    if (targets.includes(p.at(-1))) return p.slice(1);
    for (const e of edges) if (e.from_status === p.at(-1) && !seen.has(e.to_status)) (seen.add(e.to_status), queue.push([...p, e.to_status]));
  }
  throw new Error(`no transition from ${from} to ${targets.join(" or ")}`);
}

/** The synthetic rows. Every value is an id made here, a number or a constant. */
export function plantSql(drill, now, edges) {
  if (!ID.test(drill)) throw new Error("bad drill id");
  const out = [`INSERT INTO accounts (id, kind, created_at, updated_at) VALUES ('${drill}', 'guest', ${now}, ${now})`];
  const order = (tag, status, paidAt = "NULL") => {
    const id = `${drill}_${tag}`;
    out.push(
      `INSERT INTO quotes (id, account_id, proof_id, piece_id, variant_id, region, supplier_sku, size_label, currency, item_minor, shipping_minor, shipping_method, shipping_source, tax_behavior, total_minor, supplier_quote_status, country, terms_version, state, created_at, expires_at, redeemed_at, redeemed_order_id)
 VALUES ('${id}_q', '${drill}', '${id}_pf', '${id}_pc', 'drill', 'EU', 'DRILL', 'drill', 'EUR', 100, 0, 'drill', 'table', 'inclusive', 100, 'unavailable', 'DE', 'drill', 'redeemed', ${now}, ${now}, ${now}, '${id}')`,
      `INSERT INTO orders (id, public_number, account_id, quote_id, status, currency, total_minor, client_idempotency_key, created_at, updated_at)
 VALUES ('${id}', '${id}', '${drill}', '${id}_q', 'awaiting_payment', 'EUR', 100, '${id}', ${now}, ${now})`,
      // paid_at stays empty, or older than the receipt job looks back (7 days): no mail is tried.
      `UPDATE orders SET captured_minor = 100, paid_at = ${paidAt} WHERE id = '${id}'`,
      ...path(edges, "awaiting_payment", [status]).map((to) => `UPDATE orders SET status = '${to}', version = version + 1 WHERE id = '${id}'`),
    );
    return id;
  };
  const job = (id, state, at) =>
    out.push(`INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at) VALUES ('${id}_job', '${id}', 1, 'original', '${state}', 'mock', 'drill', ${at}, ${at})`);

  const s1 = order("s1", "in_hold", now - 8 * DAY);
  job(s1, "queued", now - DAY);
  // Marked as started, so the sweeper looks for the instance and does not start the job.
  out.push(`INSERT INTO job_fulfilment (job_id, order_id, hold_until, workflow_instance_id, workflow_started_at, end_reason, updated_at) VALUES ('${s1}_job', '${s1}', ${now - DAY}, '${s1}_job', ${now - DAY}, 'workflow_errored', ${now})`);
  job(order("s2", "submitting"), "submitting", now - 3600);
  order("r1", "refund_failed");
  const r3 = order("r3", "in_production");
  out.push(
    `INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, due_by, opened_at, updated_at) VALUES ('${r3}_dp', '${r3}', '${r3}_pi', 100, 'EUR', 'needs_response', ${now + 5 * DAY}, ${now}, ${now})`,
    `INSERT INTO ops_counters (kind, bucket_min, count) VALUES ('webhook_handler_error', ${Math.floor(now / 60)}, 1) ON CONFLICT(kind, bucket_min) DO UPDATE SET count = count + 1`,
    `INSERT INTO ops_heartbeats (name, last_ok_at) VALUES ('${HEARTBEAT}', ${now - 27 * 3600}) ON CONFLICT(name) DO UPDATE SET last_ok_at = excluded.last_ok_at`,
  );
  return out;
}

/** Ends each condition. `orders` holds the drill's orders as they are now. */
export function settleSql(drill, now, edges, orders, heartbeatBefore) {
  if (!ID.test(drill)) throw new Error("bad drill id");
  const mine = `LIKE '${drill.replace("_", "\\_")}\\_%' ESCAPE '\\'`;
  return [
    `UPDATE disputes SET closed_at = ${now}, outcome = 'won', status = 'won', updated_at = ${now} WHERE order_id ${mine} AND closed_at IS NULL`,
    `UPDATE production_jobs SET state = 'cancelled', updated_at = ${now} WHERE order_id ${mine}`,
    ...orders.flatMap((o) => path(edges, o.status, ["cancelled", "refunded", "delivered"]).map((to) => `UPDATE orders SET status = '${to}', version = version + 1 WHERE id = '${o.id}'`)),
    // The real value when there was one; a drill value (older than 26 h) is never kept.
    heartbeatBefore === null || heartbeatBefore === undefined
      ? `DELETE FROM ops_heartbeats WHERE name = '${HEARTBEAT}' AND last_ok_at < ${now - 26 * 3600}`
      : `UPDATE ops_heartbeats SET last_ok_at = ${Number(heartbeatBefore)} WHERE name = '${HEARTBEAT}' AND last_ok_at < ${Number(heartbeatBefore)}`,
  ];
}

/** Deletes the rows; run after settleSql, since only a finished order may be deleted. */
export function removeSql(drill) {
  if (!ID.test(drill)) throw new Error("bad drill id");
  const mine = `LIKE '${drill.replace("_", "\\_")}\\_%' ESCAPE '\\'`;
  return [
    `DELETE FROM disputes WHERE order_id ${mine}`,
    `DELETE FROM job_fulfilment WHERE order_id ${mine}`,
    `DELETE FROM production_jobs WHERE order_id ${mine}`,
    `DELETE FROM orders WHERE account_id = '${drill}'`,
    `DELETE FROM quotes WHERE account_id = '${drill}'`,
    `DELETE FROM accounts WHERE id = '${drill}'`,
  ];
}

export function parseArgs(argv) {
  const a = { env: "", execute: false, cleanup: null, persistTo: null, api: null, record: null };
  for (let i = 0; i < argv.length; i++) {
    const v = () => argv[++i] ?? "";
    if (argv[i] === "--env") a.env = v();
    else if (argv[i] === "--execute") a.execute = true;
    else if (argv[i] === "--cleanup") a.cleanup = v();
    else if (argv[i] === "--persist-to") a.persistTo = v();
    else if (argv[i] === "--api") a.api = v();
    else if (argv[i] === "--record") a.record = v();
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (a.env !== "staging" && a.env !== "local") throw new Error(`refuses --env '${a.env || "<none>"}': this drill runs against staging, or locally`);
  if (a.env === "local" && !a.persistTo) throw new Error("--env local needs --persist-to <state dir>/wrangler-state");
  if (a.env === "staging" && (a.api || a.persistTo)) throw new Error("--api and --persist-to are for --env local");
  if (a.cleanup !== null && !ID.test(a.cleanup)) throw new Error("--cleanup needs the drill id the run printed");
  a.api ??= a.env === "local" ? "http://127.0.0.1:8787" : "https://api.staging.generatedart.com";
  if (a.env === "local" && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(a.api)) throw new Error("--api must be a local address");
  return a;
}

async function main() {
  const cwd = new URL("..", import.meta.url).pathname;
  const a = parseArgs(process.argv.slice(2));
  const nowS = () => Math.floor(Date.now() / 1000);
  const { DRILL_OPERATOR: operator, DRILL_ON_CALL: onCall } = process.env;
  const writes = a.execute || a.cleanup;
  if (a.env === "staging" && writes) {
    if (a.execute && (!operator || !onCall)) throw new Error("set DRILL_OPERATOR and DRILL_ON_CALL to the people running it and on call");
    if (/staging-pending-/.test(readFileSync(`${cwd}wrangler.toml`, "utf8"))) throw new Error("staging ids are still placeholders (staging-pending-*); create staging first (#23)");
  }
  const target = a.env === "staging" ? ["--env", "staging", "--remote"] : ["--local", "--persist-to", a.persistTo];
  const run = (statements) => {
    const text = execFileSync("npx", ["wrangler", "d1", "execute", "CONSUMER_DB", ...target, "--json", "--command", [].concat(statements).join(";\n")], { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } }).toString();
    return JSON.parse(text.slice(text.indexOf("[")))[0].results;
  };

  if (!writes) {
    const { TRANSITIONS } = await import("../src/orders/state.ts").catch(() => ({ TRANSITIONS: null }));
    const edges = TRANSITIONS?.map((t) => ({ from_status: t.from, to_status: t.to }));
    console.log(`Dry run (${a.env}, ${a.api}): nothing is sent or written. --execute would post three unsigned webhooks and run:\n`);
    console.log(edges ? plantSql("drill_000000000000", nowS(), edges).join(";\n") + ";" : "(the SQL needs order_transitions; Node 22.18 or later prints it)");
    return;
  }

  const edges = run("SELECT from_status, to_status FROM order_transitions");
  const clean = (drill, heartbeatBefore) => {
    run(settleSql(drill, nowS(), edges, run(`SELECT id, status FROM orders WHERE account_id = '${drill}'`), heartbeatBefore));
    try {
      run(removeSql(drill));
      console.log("cleanup: every drill row is removed");
      return true;
    } catch {
      console.log(`cleanup: the conditions have ended, but some finished orders of ${drill} stay (another job wrote to them)`);
      return false;
    }
  };
  if (a.cleanup) return void clean(a.cleanup, null);

  const states = () => Object.fromEntries(run("SELECT rule, state, first_seen_at, last_fired_at, last_cleared_at FROM alert_state").map((r) => [r.rule, r]));
  const busy = Object.values(states()).filter((s) => s.state === "firing" && DRILLED.includes(s.rule)).map((s) => s.rule);
  if (busy.length) throw new Error(`already firing: ${busy.join(", ")}. Clear these first, or the drill proves nothing`);

  const drill = `drill_${randomBytes(6).toString("hex")}`;
  const heartbeatBefore = run(`SELECT last_ok_at FROM ops_heartbeats WHERE name = '${HEARTBEAT}'`)[0]?.last_ok_at ?? null;
  console.log(`drill id ${drill}; if this run is interrupted: node scripts/alert_drill.mjs --env ${a.env}${a.persistTo ? ` --persist-to ${a.persistTo}` : ""} --cleanup ${drill}`);

  // wrangler dev runs no cron by itself: fire the evaluator on its minute.
  let lastTick = 0;
  const tick = async () => {
    const minute = Math.floor(Date.now() / 60000);
    if (a.env !== "local" || minute % 5 !== 0 || minute === lastTick) return;
    lastTick = minute;
    for (const cron of ["*/5 * * * *", "* * * * *"]) {
      const r = await fetch(`${a.api}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(cron)}`);
      if (!r.ok) throw new Error(`local cron answered ${r.status}`);
    }
  };
  const seen = Object.fromEntries(DRILLED.map((r) => [r, {}]));
  const until = async (limit, done) => {
    for (const t0 = nowS(); ; await wait(15000)) {
      await tick();
      const s = states();
      const left = DRILLED.filter((r) => !done(r, s[r]));
      if (!left.length || nowS() - t0 > limit) return left;
    }
  };

  const started = nowS();
  let removed = false;
  try {
    run(plantSql(drill, started, edges));
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${a.api}/v1/webhooks/payments`, { method: "POST", body: "{}" });
      if (r.status !== 400) throw new Error(`an unsigned webhook answered ${r.status}, not 400`);
    }
    console.log(`planted; waiting up to ${FIRE_LIMIT_S / 60} minutes for ${DRILLED.length} rules to fire`);
    const silent = await until(FIRE_LIMIT_S, (r, s) => {
      if (s?.state === "firing" && s.first_seen_at >= started) seen[r] = { after: s.first_seen_at - started, once: s.last_fired_at === s.first_seen_at };
      return seen[r].after !== undefined;
    });
    console.log(silent.length ? `did not fire: ${silent.join(", ")}` : "all fired");
  } finally {
    removed = clean(drill, heartbeatBefore);
  }
  const cleaned = nowS();
  console.log(`waiting up to ${RESOLVE_LIMIT_S / 60} minutes for every rule to resolve`);
  await until(RESOLVE_LIMIT_S, (r, s) => {
    if (s?.state === "clear" && s.last_cleared_at >= started) seen[r].cleared = Math.max(0, s.last_cleared_at - cleaned);
    return seen[r].after === undefined || seen[r].cleared !== undefined;
  });

  const ok = DRILLED.every((r) => seen[r].once && seen[r].cleared !== undefined);
  const day = new Date().toISOString().slice(0, 10);
  const text = [
    `# Alert drill ${day} (${a.env})`,
    ``,
    `- Operator: ${operator ?? "(local run)"}`,
    `- On call: ${onCall ?? "(local run)"}`,
    `- Commit of this checkout: ${execFileSync("git", ["rev-parse", "HEAD"], { cwd }).toString().trim()}`,
    `- Drill id: ${drill}; synthetic rows ${removed ? "removed" : "finished, some kept"}`,
    ``,
    `| Rule | Fired after | Sent once before cleanup | Resolved after cleanup | Seen in the channel, once (operator) |`,
    `|---|---|---|---|---|`,
    ...DRILLED.map((r) => `| ${r} | ${seen[r].after === undefined ? "**did not fire**" : `${seen[r].after} s`} | ${seen[r].once ? "yes" : "**no**"} | ${seen[r].cleared === undefined ? "**no**" : `${seen[r].cleared} s`} | ${a.env === "local" ? "mock channel" : ""} |`),
    ``,
    `W2 is a count written to the database, not a real handler failure. The other columns come from \`alert_state\`.`,
    a.env === "local" ? `A local run is not gate G7.` : `Gate G7 also needs the last column filled in by the operator.`,
    ``,
  ].join("\n");
  const file = a.record ?? (a.env === "staging" ? new URL(`../../../docs/release/alert-drill-${day}.md`, import.meta.url).pathname : null);
  if (file) writeFileSync(file, text);
  console.log(`\n${text}${file ? `wrote ${file}\n` : ""}`);
  process.exitCode = ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => {
    console.error(`alert_drill: ${e.stderr?.toString().trim().split("\n").slice(-3).join(" ") || e.message}`);
    process.exit(2);
  });
}
