// REL-503 (#63): OrderWorkflow.run over a fake step runner with Workflow
// replay semantics (a completed step returns its stored result and is not
// run again), step retries, and sleeps that let the test move the supplier.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { captureLogs } from "./helpers/env.mjs";
import { scan } from "./leak/scan.mjs";
import { RESERVED } from "./leak/sentinels.mjs";
import { ADDRESSES, paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

function fakeStep({ onSleep = () => {}, onWait = null, cache = new Map(), failOnce = new Set() } = {}) {
  const log = [];
  const step = {
    log,
    cache,
    async do(name, a, b) {
      const fn = typeof a === "function" ? a : b;
      const cfg = typeof a === "function" ? {} : a;
      if (cache.has(name)) return structuredClone(cache.get(name));
      const limit = cfg?.retries?.limit ?? 0;
      for (let attempt = 0; ; attempt++) {
        try {
          if (failOnce.has(name)) {
            failOnce.delete(name);
            throw new Error("transient");
          }
          const r = await fn();
          // Workflow step results must be serialisable.
          const stored = JSON.parse(JSON.stringify(r ?? null));
          cache.set(name, stored);
          log.push(name);
          return structuredClone(stored);
        } catch (e) {
          if (attempt >= limit) throw e;
        }
      }
    },
    async sleep(name, d) { log.push(`sleep:${name}`); await onSleep(name, d); },
    // A wait ends with the event (onWait returned true) or throws on timeout, as the platform's does.
    async waitForEvent(name, o) {
      log.push(`wait:${name}`);
      if (onWait && (await onWait(name, o))) return { type: o.type, payload: {} };
      await onSleep(name, o.timeout);
      throw new Error("wait timed out");
    },
    // Throws for a time already past, as the platform's does.
    async sleepUntil(name, ts) {
      log.push(`sleepUntil:${name}`);
      if (Number(ts) <= Date.now()) throw new Error("You can't sleep until a time in the past, time-traveler");
      await onSleep(name, ts);
    },
  };
  return step;
}

const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const order = (t) => t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status;
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];

test("one synthetic print: the Workflow body takes paid to delivered; a replay changes nothing", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  let polls = 0;
  const step = fakeStep({
    onSleep: (name) => {
      if (!name.startsWith("poll-")) return;
      const id = job(t).supplier_order_id;
      polls++;
      if (polls === 1) sup.advance(id, "in_production");
      if (polls === 2) sup.advance(id, "shipped", { id: "shp_wf" });
      if (polls === 3) sup.advance(id, "delivered");
    },
  });
  const result = await W.runOrderWorkflow(t.env, P(t), step);
  assert.equal(result, "delivered");
  assert.equal(order(t), "delivered");
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 1);
  assert.deepEqual(step.log.slice(0, 7), ["load", "sleepUntil:hold", "job-state", "recheck", "master-copy", "cost-check", "submit"]);
  assert.ok(step.log.includes("finish"));
  // Replay from the stored step results (as after an eviction): no new supplier call, no new event.
  const calls = sup.calls.length;
  const events = t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ?", t.orderId)[0].n;
  const replay = fakeStep({ cache: step.cache });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), replay), "delivered");
  assert.equal(sup.calls.length, calls);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ?", t.orderId)[0].n, events);
});

test("a transient failure in submit is retried by the step and still creates one supplier order", async () => {
  const t = await paidOrder();
  const step = fakeStep({ failOnce: new Set(["submit"]), onSleep: (n) => { if (n === "poll-0") sup.advance(job(t).supplier_order_id, "delivered"); } });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  assert.equal(sup.calls.filter((c) => c.op === "createOrder").length, 1);
});

test("a job held before reaching the supplier ends the run with no supplier call", async () => {
  const t = await paidOrder();
  const step = fakeStep({ onSleep: (n) => { if (n === "hold") t.db.raw.prepare("UPDATE production_jobs SET state = 'held' WHERE id = ?").run(t.jobId); } });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "job_held");
  assert.equal(sup.calls.filter((c) => c.op === "createOrder" || c.op === "findOrdersByReference").length, 0);
});

test("the poll loop is bounded", async () => {
  const t = await paidOrder();
  const step = fakeStep();
  const r = await captureLogs(() => W.runOrderWorkflow(t.env, P(t), step));
  assert.equal(r.result, "poll_limit");
  assert.equal(step.log.filter((n) => n.startsWith("refresh-")).length, W.MAX_POLLS);
});

test("wrangler: entry exports the class; binding in local and staging, not production", () => {
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^main = "src\/worker\.ts"$/m);
  const worker = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
  assert.match(worker, /export \{ OrderWorkflow \} from "\.\/orders\/workflow"/);
  const prod = toml.slice(toml.indexOf("[env.production]"), toml.indexOf("\n[triggers]"));
  assert.ok(!/workflows\]\]/.test(prod), "production binding is added by the owner at launch");
  assert.match(toml, /\[\[env\.staging\.workflows\]\][\s\S]*?class_name = "OrderWorkflow"/);
  assert.match(toml, /^\[\[workflows\]\][\s\S]*?binding\s+= "ORDER_WORKFLOW"/m);
});

test("a job marked cancel_requested during the hold ends the run at the recheck, with no supplier call and no polling", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  const step = fakeStep({ onSleep: (n) => { if (n === "hold") t.db.raw.prepare("UPDATE production_jobs SET state = 'cancel_requested' WHERE id = ?").run(t.jobId); } });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "job_cancelled");
  assert.deepEqual(step.log, ["load", "sleepUntil:hold", "job-state", "recheck", "finish"]);
  assert.equal(sup.count("createOrder"), 0);
});

// ── wake by a supplier callback ─────────────────────────────────────────────
const callbackPath = (t) => new URL(sup.orders.get(job(t).supplier_order_id).payload.callback_url).pathname;

test("a supplier callback wakes the run: shipped is recorded and mailed with no poll timeout; the event holds the job id only", async () => {
  const mailed = [];
  W.registerOrderMailer(async (m) => (mailed.push(m.template), { ok: true }));
  const events = [];
  const binding = { create: async () => {}, get: async (id) => ({ sendEvent: async (e) => void events.push({ id, ...e }) }) };
  const t = await paidOrder({ masterAt: "draft", env: { ORDER_WORKFLOW: binding } });
  const slept = [];
  const step = fakeStep({
    onSleep: (n) => { slept.push(n); if (n !== "hold") sup.advance(job(t).supplier_order_id, "delivered"); },
    onWait: async (name, o) => {
      if (name !== "poll-0") return false;
      assert.deepEqual(o, { type: "supplier-update", timeout: 6 * 3600 * 1000 });
      sup.advance(job(t).supplier_order_id, "shipped", { id: "shp_cb" });
      const r = await t.call("POST", callbackPath(t), { origin: null, body: '{"status":"anything"}' });
      assert.equal(r.status, 200, r.text);
      assert.equal(order(t), "in_production", "the callback itself moves no order status");
      return events.length === 1;
    },
  });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  assert.deepEqual(events, [{ id: t.jobId, type: "supplier-update", payload: { job_id: t.jobId } }]);
  assert.deepEqual(slept, ["hold", "poll-1"], "the first wait ended by the event");
  assert.equal(mailed.filter((m) => m === "order_shipped").length, 1);
});

test("a callback still answers 200 when the wake fails, and wakes nothing once the run has ended", async () => {
  let gets = 0;
  const binding = { create: async () => {}, get: async () => { gets++; throw new Error("instance not found"); } };
  const t = await paidOrder({ env: { ORDER_WORKFLOW: binding } });
  await W.tick(t.env, P(t), t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h + 1);
  const post = () => t.call("POST", callbackPath(t), { origin: null, body: "{}" });
  const { lines } = await captureLogs(async () => assert.equal((await post()).status, 200));
  assert.equal(gets, 1);
  assert.ok(lines.some((l) => l.includes("workflow_wake_failed")));
  t.db.raw.prepare("UPDATE job_fulfilment SET ended_at = 1, end_reason = 'delivered'").run();
  t.env.RATE_LIMIT.map.clear(); // past the 30 s throttle
  assert.equal((await post()).status, 200);
  assert.equal(gets, 1);
});

test("a wait that fails at once falls back to sleeping the poll interval, so the polls are not spent in a moment", async () => {
  const t = await paidOrder();
  const slept = [];
  const step = fakeStep({ onSleep: (n, d) => { slept.push([n, d]); if (n === "poll-1") sup.advance(job(t).supplier_order_id, "delivered"); } });
  step.waitForEvent = async () => { throw new Error("internal error"); };
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  assert.deepEqual(slept.slice(1), [["poll-0", "21600 seconds"], ["poll-1", "21600 seconds"]]);
});

// ── cost check ──────────────────────────────────────────────────────────────
const quoteOf = (items, shipping = 300, over = {}) => [{ method: "Standard", tracked: true, items_minor: items, shipping_minor: shipping, tax_minor: null, currency: "EUR", delivery_days_min: 3, delivery_days_max: 7, ...over }];
for (const [name, quote, env, cost, alerts] of [
  ["unchanged", () => quoteOf(500), {}, "ok", 0],
  ["10 % up is inside the default limit", () => quoteOf(580), {}, "ok", 0],
  ["25 % up", () => quoteOf(700), {}, "drift", 1],
  ["25 % down", () => quoteOf(300), {}, "drift", 1],
  ["5 % up with a 400 bp limit", () => quoteOf(540), { SUPPLIER_COST_ALERT_BP: "400" }, "drift", 1],
  ["another currency", () => quoteOf(500, 300, { currency: "USD" }), {}, "unavailable", 0],
  ["supplier timeout", () => { throw new W.SupplierError("timeout", "supplier timed out"); }, {}, "unavailable", 0],
  ["unexpected answer", () => null, {}, "unavailable", 0],
]) {
  test(`cost check, ${name}: outcome ${cost}, ${alerts} alert, the print is submitted either way`, async () => {
    const t = await paidOrder({ env: { ALERT_MOCK: "1", ...env } });
    sup.script.quote = quote;
    W.mockAlerts.length = 0;
    const step = fakeStep({ onSleep: (n) => { if (n === "poll-0") sup.advance(job(t).supplier_order_id, "delivered"); } });
    assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
    assert.deepEqual(step.cache.get("cost-check"), { cost });
    const drift = W.mockAlerts.filter((a) => a.summary === "supplier_cost_drift");
    assert.equal(drift.length, alerts);
    if (alerts) {
      const q = quote()[0];
      assert.equal(drift[0].severity, "warn");
      assert.deepEqual(drift[0].fields, { order_id: t.orderId, job_id: t.jobId, expect: 800, got: q.items_minor + q.shipping_minor, code: "EUR" });
    }
    assert.equal(sup.count("createOrder"), 1);
    const asked = sup.calls.filter((c) => c.op === "quote").at(-1).input;
    assert.deepEqual(asked.destination, { country: "DE", postal_code: "10115" }, "no name or street in a quote call");
  });
}

test("a cost-check step that times out for good does not stop the print", async () => {
  const t = await paidOrder();
  const step = fakeStep({ onSleep: (n) => { if (n === "poll-0") sup.advance(job(t).supplier_order_id, "delivered"); } });
  const run = step.do;
  step.do = (name, a, b) => (name === "cost-check" ? Promise.reject(new Error("step timed out")) : run(name, a, b));
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  assert.equal(sup.count("createOrder"), 1);
});

// ── what the platform stores ────────────────────────────────────────────────
test("params and step results of a full run hold ids, state names and keys only", async () => {
  const ship = { ...ADDRESSES.DE, name: "Zz Sentinel Buyer", line1: RESERVED.postal_line };
  const t = await paidOrder({ masterAt: "draft", ship });
  let polls = 0;
  const step = fakeStep({
    onSleep: (n) => {
      if (n === "hold") return;
      const id = job(t).supplier_order_id;
      if (++polls === 1) sup.advance(id, "shipped", { id: "shp_leak" });
      else sup.advance(id, "delivered");
    },
  });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  const stored = JSON.stringify({ params: P(t), steps: Object.fromEntries(step.cache) });
  assert.deepEqual(scan([{ name: "order workflow", kind: "workflow", content: stored }]), []);
  for (const v of [ship.name, ship.line1, ship.city, ship.postal_code, t.email, t.snap.supplier_sku, "SYN000000001", "track.example"]) assert.ok(!stored.includes(v), v);
  const keys = new Set();
  JSON.parse(stored, (k, v) => (k && !/^\d+$/.test(k) && keys.add(k), v));
  const names = [...keys].filter((k) => !step.cache.has(k)).sort();
  assert.deepEqual(names, ["cost", "delivered", "hold_until", "job_id", "key", "ok", "order_id", "params", "sent", "stage", "state", "steps"]);
});

// ── the hold ────────────────────────────────────────────────────────────────
test("a run that starts after the hold (late start, restart, resubmit, reprint) goes on to the supplier", async () => {
  const t = await paidOrder();
  t.db.raw.prepare("UPDATE job_fulfilment SET hold_until = ? WHERE job_id = ?").run(Math.floor(Date.now() / 1000) - 60, t.jobId);
  const step = fakeStep({ onSleep: (n) => { if (n === "poll-0") sup.advance(job(t).supplier_order_id, "delivered"); } });
  assert.equal(await W.runOrderWorkflow(t.env, P(t), step), "delivered");
  assert.equal(sup.count("createOrder"), 1);
  assert.deepEqual(step.log.slice(0, 5), ["load", "sleepUntil:hold", "hold-over", "job-state", "recheck"]);
});

test("a hold that fails for another reason is not cut short: the run fails and nothing reaches the supplier", async () => {
  const t = await paidOrder();
  const step = fakeStep({ onSleep: (n) => { if (n === "hold") throw new Error("internal error"); } });
  await assert.rejects(W.runOrderWorkflow(t.env, P(t), step), /internal error/);
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(job(t).state, "queued");
});
