// REL-510b (#82), surface 5: what the Workflows engine stores for an order.
// It keeps the instance id and params, every step's result, and the message of
// every failed attempt, outside our databases and their retention. Those may
// hold ids, states, times and R2 keys only. The run is the real body
// (runOrderWorkflow) on a recorder that stores what the engine would.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { scan } from "./leak/scan.mjs";
import { RESERVED, DEVICE_LABEL, SAMPLE_VALUE } from "./leak/sentinels.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const NAME = "Zz Sentinel Buyer";
const POSTCODE = "99999";
const SHIP = { name: NAME, line1: RESERVED.postal_line, line2: null, city: "Zzsentinelstadt", region: null, postal_code: POSTCODE, country: "DE" };

/** Runs the order on a recorder. `state` is what the engine would store. */
async function record(t, { onSleep = () => {} } = {}) {
  const state = { id: null, params: null, steps: [], errors: [] };
  const step = {
    async do(name, a, b) {
      const [cfg, fn] = typeof a === "function" ? [{}, a] : [a, b];
      for (let attempt = 0; ; attempt++) {
        try {
          const output = JSON.parse(JSON.stringify((await fn()) ?? null));
          state.steps.push({ name, output });
          return structuredClone(output);
        } catch (e) {
          state.errors.push({ step: name, name: e.name, message: e.message });
          if (attempt >= (cfg?.retries?.limit ?? 0)) throw e;
        }
      }
    },
    async sleep(name) { await onSleep(name); },
    async sleepUntil(name) { await onSleep(name); },
    async waitForEvent(name) { await onSleep(name); throw new Error("timed out"); },
  };
  t.db.raw.exec("DELETE FROM job_fulfilment");
  const binding = { create: async ({ id, params }) => Object.assign(state, { id, params }) };
  await W.startOrderWorkflow({ ...t.env, ORDER_WORKFLOW: binding }, t.jobId);
  const { result } = await captureLogs(() => W.runOrderWorkflow(t.env, state.params, step).catch((e) => `threw:${e.message}`));
  return { state, result };
}

async function sentinelOrder() {
  const t = await paidOrder({ masterAt: "draft", ship: SHIP });
  // The snapshot refuses edits by trigger, so the address goes in through the quote and
  // the email is the account's own, as on a real order.
  const snap = t.db.raw.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(t.orderId);
  assert.ok(JSON.stringify(snap).includes(RESERVED.postal_line), "control: the order carries the sentinel address");
  assert.ok(snap.contact_email, "control: and an email");
  t.publicNumber = t.db.raw.prepare("SELECT public_number AS n FROM orders WHERE id = ?").get(t.orderId).n;
  t.needles = [NAME, POSTCODE, SHIP.city, RESERVED.postal_line, snap.contact_email, t.publicNumber, t.account];
  return t;
}

function assertClean(t, state) {
  const text = JSON.stringify(state);
  for (const n of t.needles) assert.ok(!text.includes(n), `stored Workflow state carries ${n}`);
  assert.deepEqual(scan([{ name: "workflow state", kind: "workflow", content: text }], { includeReserved: true }), []);
}

const advance = (t, id, stages) => (name) => {
  if (name.startsWith("poll-") && stages.length) sup.advance(id(), ...stages.shift());
};

test("a delivered order: instance params are two ids, and every step result has a known shape", async () => {
  const t = await sentinelOrder();
  const id = () => t.db.raw.prepare("SELECT supplier_order_id AS s FROM production_jobs WHERE id = ?").get(t.jobId).s;
  const { state, result } = await record(t, { onSleep: advance(t, id, [["in_production"], ["shipped", { id: "shp_leak" }], ["delivered"]]) });
  assert.equal(result, "delivered");
  assert.ok(sup.calls.some((c) => JSON.stringify(c).includes(RESERVED.postal_line)), "control: the address did reach the supplier");
  assert.equal(state.id, t.jobId);
  assert.deepEqual(state.params, { order_id: t.orderId, job_id: t.jobId });
  assertClean(t, state);
  // A new key in a step result has to be added here, by someone who read what it holds.
  // `cost` is the outcome word of the supplier cost check in #317.
  const known = new Set(["cost", "hold_until", "state", "sent", "ok", "key", "stage", "delivered", "end", "reason"]);
  for (const s of state.steps) {
    if (s.output && typeof s.output === "object") for (const k of Object.keys(s.output)) assert.ok(known.has(k), `step ${s.name} stores a new key: ${k}`);
    else assert.match(String(s.output), /^[a-z_]+$/, `step ${s.name} stores free text`);
  }
});

for (const op of ["findOrdersByReference", "createOrder", "getOrder"]) {
  test(`a supplier error that quotes the buyer, in ${op}, is not what the engine stores`, async () => {
    const t = await sentinelOrder();
    sup.script[op] = () => { throw new Error(`cannot ship to ${NAME}, ${RESERVED.postal_line}, ${POSTCODE} ${DEVICE_LABEL} ${SAMPLE_VALUE}`); };
    const { state, result } = await record(t);
    assert.match(result, /^threw:/, "the step gives up after its retries");
    assert.ok(state.errors.length > 0, "control: failed attempts were recorded");
    assertClean(t, state);
  });
}

test("control: the scan finds a sentinel planted in a step result and in an error", async () => {
  const t = await sentinelOrder();
  for (const planted of [{ steps: [{ name: "submit", output: { line1: RESERVED.postal_line } }] }, { errors: [{ step: "submit", message: `rejected ${RESERVED.postal_line}` }] }]) {
    assert.throws(() => assertClean(t, planted), /stored Workflow state carries/);
    assert.ok(scan([{ name: "s", kind: "workflow", content: JSON.stringify(planted) }], { includeReserved: true }).length > 0);
  }
});
