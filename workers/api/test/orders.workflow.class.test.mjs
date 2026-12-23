// REL-503 (#63): OrderWorkflow.run over a fake step runner with Workflow
// replay semantics (a completed step returns its stored result and is not
// run again), step retries, and sleeps that let the test move the supplier.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

function fakeStep({ onSleep = () => {}, cache = new Map(), failOnce = new Set() } = {}) {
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
    async sleepUntil(name, ts) { log.push(`sleepUntil:${name}`); await onSleep(name, ts); },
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
  assert.deepEqual(step.log.slice(0, 6), ["load", "sleepUntil:hold", "job-state", "recheck", "master-copy", "submit"]);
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

// ── a failed run (#81 S5) ───────────────────────────────────────────────────
const mark = (t) => t.db.q("SELECT ended_at, end_reason FROM job_fulfilment WHERE job_id = ?", t.jobId)[0];
const recorded = (t, step) => captureLogs(() => W.recordErrors(t.env, P(t), step, () => W.runOrderWorkflow(t.env, P(t), step)));

test("a run that fails is recorded and still fails; a restart that reads the supplier clears the mark, and its own end is kept", async () => {
  const t = await paidOrder();
  const broken = fakeStep();
  const run = broken.do;
  broken.do = (name, a, b) => (name === "submit" ? Promise.reject(new Error("supplier unreachable")) : run(name, a, b));
  await assert.rejects(recorded(t, broken), /supplier unreachable/);
  assert.deepEqual({ ...mark(t) }, { ended_at: null, end_reason: "workflow_errored" });

  let atFirstPoll = null;
  const restart = fakeStep({ onSleep: (n) => {
    if (n !== "poll-0") return;
    atFirstPoll = mark(t).end_reason;
    sup.advance(job(t).supplier_order_id, "delivered");
  } });
  assert.equal((await recorded(t, restart)).result, "delivered");
  assert.equal(atFirstPoll, null, "cleared once the run reads the supplier");
  assert.equal(mark(t).end_reason, "delivered");
  assert.notEqual(mark(t).ended_at, null);
});

test("a restart that ends before the supplier replaces the mark with its own reason; a failed record keeps the first error", async () => {
  const t = await paidOrder();
  t.db.raw.prepare("UPDATE job_fulfilment SET end_reason = 'workflow_errored' WHERE job_id = ?").run(t.jobId);
  const step = fakeStep({ onSleep: (n) => { if (n === "hold") t.db.raw.prepare("UPDATE production_jobs SET state = 'held' WHERE id = ?").run(t.jobId); } });
  assert.equal((await recorded(t, step)).result, "job_held");
  assert.equal(mark(t).end_reason, "job_held");

  const down = fakeStep();
  down.do = async (name) => { throw new Error(name === "record-error" ? "database down" : "first error"); };
  await assert.rejects(recorded(await paidOrder(), down), /first error/);
});

test("the Workflow class records its failures", () => {
  assert.match(readFileSync(new URL("../src/orders/workflow.ts", import.meta.url), "utf8"), /recordErrors\(this\.env, event\.payload, steps, \(\) => runOrderWorkflow\(/);
});
