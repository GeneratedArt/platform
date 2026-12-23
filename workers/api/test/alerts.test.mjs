// alert() and scheduled-job isolation (REL-604a #41).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";

const A = await loadModule("src/lib/alerts.ts", "alerts");
const C = await loadModule("src/cron.ts", "cron");

function fakeFetch(status = 200) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status });
  };
  f.calls = calls;
  return f;
}

test("alert posts once, then is muted for the same key", async () => {
  const env = makeEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x", ENVIRONMENT: "staging" });
  const f = fakeFetch();
  const r1 = await captureLogs(() => A.alert(env, { key: "cron:frozen_audit", severity: "page", summary: "cron_failed", fields: { job: "frozen_audit" } }, { fetch: f }));
  const r2 = await captureLogs(() => A.alert(env, { key: "cron:frozen_audit", severity: "page", summary: "cron_failed", fields: { job: "frozen_audit" } }, { fetch: f }));
  assert.deepEqual([r1.result, r2.result], ["sent", "muted"]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://hooks.example/x");
  assert.ok([...env.RATE_LIMIT.map.keys()].some((k) => /^alert:mute:[0-9a-f]{16}$/.test(k)));
});

test("the posted body carries only allow-listed fields and the fixed summary", async () => {
  const env = makeEnv({ ALERT_WEBHOOK_URL: "https://hooks.example/alerts", SLACK_WEBHOOK_URL: "https://hooks.example/slack" });
  const f = fakeFetch();
  await captureLogs(() =>
    A.alert(env, { key: "uptime:generatedart.com/make/", severity: "page", summary: "uptime_failed", fields: { url: "https://generatedart.com/make/", got: "503", email: "leak.sentinel@example.com", note: "free text" } }, { fetch: f }),
  );
  assert.equal(f.calls[0].url, "https://hooks.example/alerts", "ALERT_WEBHOOK_URL wins over SLACK_WEBHOOK_URL");
  const text = f.calls[0].body.text;
  assert.match(text, /Uptime probe failed/);
  assert.match(text, /url: `https:\/\/generatedart\.com\/make\/`/);
  assert.ok(!/leak\.sentinel|free text|email|note/.test(text), text);
});

test("no webhook: returns unrouted and logs one error-level alert_unrouted line", async () => {
  const env = makeEnv();
  const { result, lines } = await captureLogs(() => A.alert(env, { key: "cron:x", severity: "warn", summary: "cron_failed" }, { fetch: fakeFetch() }));
  assert.equal(result, "unrouted");
  const un = lines.filter((l) => l.includes('"msg":"alert_unrouted"')).map((l) => JSON.parse(l));
  assert.equal(un.length, 1);
  assert.equal(un[0].level, "error");
});

test("a failed post is unrouted, not silent", async () => {
  const env = makeEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x" });
  const { result, lines } = await captureLogs(() => A.alert(env, { key: "cron:y", severity: "page", summary: "cron_failed" }, { fetch: fakeFetch(500) }));
  assert.equal(result, "unrouted");
  assert.ok(lines.some((l) => l.includes('"alert_unrouted"') && l.includes("status_500")));
});

test("a post that did not arrive does not mute the next one; one that did still does", async () => {
  const env = makeEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x" });
  const send = (fetch) => captureLogs(() => A.alert(env, { key: "cron:z", severity: "page", summary: "cron_failed" }, { fetch }));
  const down = async () => { throw new TypeError("fetch failed: https://hooks.example/x"); };
  const failed = await send(down);
  assert.equal(failed.result, "unrouted");
  assert.ok(!failed.lines.some((l) => l.includes("hooks.example")), "the webhook URL is a secret and stays out of the log");
  assert.equal((await send(fakeFetch(500))).result, "unrouted");
  const up = fakeFetch();
  assert.equal((await send(up)).result, "sent");
  assert.equal((await send(up)).result, "muted");
  assert.equal(up.calls.length, 1);
});

test("alert() never throws: with no KV binding, and with KV down, a failed post is still unrouted", async () => {
  const down = async () => { throw new Error("kv_down"); };
  for (const RATE_LIMIT of [undefined, { get: down, put: down, delete: down }, { get: async () => null, put: async () => {}, delete: down }]) {
    const env = { ...makeEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x" }), RATE_LIMIT };
    const { result } = await captureLogs(() => A.alert(env, { key: "cron:k", severity: "page", summary: "cron_failed" }, { fetch: fakeFetch(500) }));
    assert.equal(result, "unrouted");
  }
});

test("a webhook that hangs is given a deadline", async () => {
  let signal;
  await captureLogs(() => A.alert(makeEnv({ SLACK_WEBHOOK_URL: "https://hooks.example/x" }), { key: "cron:h", severity: "page", summary: "cron_failed" }, { fetch: async (_u, init) => { signal = init.signal; return new Response(null, { status: 200 }); } }));
  assert.ok(signal instanceof AbortSignal);
});

test("ALERT_MOCK records instead of posting", async () => {
  const env = makeEnv({ ALERT_MOCK: "1", SLACK_WEBHOOK_URL: "https://hooks.example/x" });
  const f = fakeFetch();
  const { result } = await captureLogs(() => A.alert(env, { key: "drill:staging", severity: "warn", summary: "drill" }, { fetch: f }));
  assert.equal(result, "sent");
  assert.equal(f.calls.length, 0);
  assert.equal(A.mockAlerts.at(-1).key, "drill:staging");
});

test("0 4 * * *: a throwing frozen audit raises exactly one cron_task_failed:frozen_audit alert and both prunes still run", async () => {
  const env = makeEnv({ ALERT_MOCK: "1" });
  const ran = [];
  const jobs = {
    "0 4 * * *": {
      frozen_audit: async () => {
        throw new Error("pin gateway down");
      },
      prune_views: async () => ran.push("prune_views"),
      prune_metrics: async () => ran.push("prune_metrics"),
    },
  };
  const pending = [];
  const { result, lines } = await captureLogs(() => C.runScheduled("0 4 * * *", env, { waitUntil: (p) => pending.push(p) }, jobs));
  assert.deepEqual(result, [false, true, true]);
  assert.equal(pending.length, 3);
  assert.deepEqual(ran.sort(), ["prune_metrics", "prune_views"]);
  const alerts = lines.filter((l) => l.includes('"msg":"alert"')).map((l) => JSON.parse(l));
  assert.deepEqual(alerts.map((a) => a.alert), ["cron_task_failed:frozen_audit"]);
  const cron = lines.filter((l) => l.includes('"msg":"cron"')).map((l) => JSON.parse(l));
  assert.deepEqual(cron.map((c) => [c.job, c.ok]).sort(), [["frozen_audit", false], ["prune_metrics", true], ["prune_views", true]]);
  assert.ok(!lines.join("\n").includes("pin gateway down"), "the error message is not logged");
});

test("the real job table covers every cron", () => {
  assert.deepEqual(Object.keys(C.JOBS).sort(), ["* * * * *", "*/5 * * * *", "0 4 * * *"]);
  assert.deepEqual(Object.keys(C.JOBS["*/5 * * * *"]), ["sweeper", "cancel_settle", "failed_jobs", "attention_expiry", "ledger_resume", "ledger_stale"]);
  assert.deepEqual(Object.keys(C.JOBS["0 4 * * *"]).sort(), ["backup_start", "consumer_retention", "frozen_audit", "ledger_match", "provider_renewal", "prune_metrics", "prune_ops_counters", "prune_views", "quote_purge", "supplier_availability", "supplier_check_stale", "support_purge", "sweeper_prune"]);
  assert.deepEqual(Object.keys(C.JOBS["* * * * *"]).sort(), ["alert_eval", "connect_expire", "consumer_exports", "master_reap", "notify_drain", "receipt_drain", "training_dispatch", "training_poll", "uptime_probe"]);
});
