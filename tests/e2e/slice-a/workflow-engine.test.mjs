// Order fulfilment on the real Workflows engine (REL-503 #63, #64, #67).
//
// The commerce journey drives the same steps with the inline driver on an
// injected clock. Here nothing does: `wrangler dev` runs OrderWorkflow itself,
// asleep on the wall clock, so a rule of the engine that a fake step runner
// does not copy fails a test. Needs a stack started with a short hold:
//
//   SLICE_A_HOLD_MINUTES=0.5 bash workers/api/scripts/slice_a_local.sh STATE_DIR 5
//   SLICE_A_STATE=STATE_DIR node --test e2e/slice-a/workflow-engine.test.mjs
//
// One order per test, on its own account; they share one hold, so they run together.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { record } from "./evidence.mjs";

const STATE = process.env.SLICE_A_STATE || "";
const API = process.env.SLICE_A_API || `http://127.0.0.1:${process.env.SLICE_A_PORT || 8787}`;
const ORIGIN = "http://localhost:5000";
const SPEC = "slice-a/workflow engine (local Worker)";
const SHIP = { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" };
const read = (f) => readFileSync(join(STATE, f), "utf8").trim();

async function unavailable() {
  if (!STATE || !["seed.json", "hooks.key", "ops.key", "hold.minutes"].every((f) => existsSync(join(STATE, f)))) return "needs a stack started with SLICE_A_HOLD_MINUTES";
  return (await fetch(`${API}/health`).then((r) => r.ok, () => false)) ? null : `local Worker unreachable at ${API}`;
}
const why = await unavailable();
const seed = why ? null : JSON.parse(read("seed.json"));
const HOLD_MS = why ? 0 : Number(read("hold.minutes")) * 60_000;

async function call(method, path, { cookie, body, headers = {} } = {}) {
  const r = await fetch(`${API}${path}`, { method, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body && JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
async function ok(p, want = [200]) {
  const r = await p;
  assert.ok(want.includes(r.status), `${r.status}: ${r.text}`);
  return r.json;
}
const hook = (path, body) => ok(call("POST", `/v1/internal/test/${path}`, { body, headers: { "x-test-key": read("hooks.key") } }));
const status = async (a, id) => (await ok(call("GET", `/v1/orders/${id}`, { cookie: a.cookie }))).order.status;

async function until(what, ms, fn) {
  for (const end = Date.now() + ms; ; await wait(400)) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`not within ${ms / 1000} s: ${what}`);
  }
}
const reach = (a, id, want, ms) => {
  let last;
  return until(`${want}`, ms, async () => (last = await status(a, id)) === want).catch((e) => assert.fail(`${e.message} (order is ${last})`));
};

/** The creates the mock supplier was sent for this order's job. */
async function creates(orderId) {
  const c = await ok(call("GET", `/v1/internal/test/captures?order_id=${orderId}`, { headers: { "x-test-key": read("hooks.key") } }));
  return c.supplier.calls.filter((x) => x.op === "createOrder" && x.input.payload.reference === c.job_ids[orderId]).map((x) => x.input.payload);
}

async function buy(a, tag, what = { proof_id: a.proofId }) {
  const q = await ok(call("POST", "/v1/quotes", { cookie: a.cookie, body: { ...what, ship_to: SHIP } }), [201]);
  const o = await ok(call("POST", "/v1/orders", { cookie: a.cookie, body: { quote_id: q.quote.id }, headers: { "Idempotency-Key": `engine-${tag}-${Date.now().toString(36)}-0123456789` } }), [201]);
  const id = o.order.id;
  // paid_at is in whole seconds, so the hold may end up to 1 s before paidAt + HOLD_MS.
  const paidAt = Date.now();
  await hook("payment/complete", { order_id: id, outcome: "paid" });
  return { id, quote: q.quote, paidAt, holdLeft: () => paidAt + HOLD_MS - Date.now() };
}
const act = (id, action, n) => ok(call("POST", `/v1/internal/orders/${id}/actions`, { body: { action, reason: "engine test", operator: "engine-test", idempotency_key: `engine-${action}-${n}-${id.slice(-8)}` }, headers: { authorization: `Bearer ${read("ops.key")}` } }));

function engine(name, fn) {
  test(name, { skip: why ?? false, timeout: 170_000 }, async () => {
    const t0 = Date.now();
    let st = "fail";
    try {
      await fn();
      st = "pass";
    } finally {
      record({ spec: `${SPEC}: ${name}`, project: "api", mode: "mock", status: st, ms: Date.now() - t0 });
    }
  });
}

describe("OrderWorkflow on the Workflows engine", { concurrency: true }, () => {
  engine("the hold is kept to its end, then one supplier order; a callback moves the order without a poll", async () => {
    const a = seed.accounts[0];
    const o = await buy(a, "hold");
    while (o.holdLeft() > 2000) {
      assert.ok(["paid", "in_hold"].includes(await status(a, o.id)), "still in its hold");
      assert.equal((await creates(o.id)).length, 0, "nothing sent during the hold");
      await wait(Math.min(3000, Math.max(200, o.holdLeft() - 2000)));
    }
    await reach(a, o.id, "in_production", 30_000);
    const sent = await creates(o.id);
    assert.equal(sent.length, 1);
    // The poll is hours away: only the callback can bring this news.
    await hook("supplier/script", { order_id: o.id, steps: [{ event: "ship" }] });
    await ok(call("POST", new URL(sent[0].callback_url).pathname, { body: {} }));
    await reach(a, o.id, "shipped", 20_000);
    assert.equal((await creates(o.id)).length, 1);
  });

  engine("a refused address, resubmitted twice unchanged: each resubmission runs, and one supplier order results", async () => {
    const a = seed.accounts[1];
    const o = await buy(a, "resubmit");
    const refuseNext = () => hook("supplier/script", { order_id: o.id, steps: [{ event: "reject_create", class: "address" }] });
    await refuseNext();
    await reach(a, o.id, "needs_attention", HOLD_MS + 30_000);
    await refuseNext();
    await act(o.id, "resubmit", 1);
    await until("the first resubmission reaches the supplier", 30_000, async () => (await creates(o.id)).length === 2);
    await reach(a, o.id, "needs_attention", 20_000);
    await act(o.id, "resubmit", 2);
    await reach(a, o.id, "in_production", 30_000);
    // Two refused creates and the accepted one, all under one reference.
    assert.equal((await creates(o.id)).length, 3);
  });

  engine("a start lost after payment: the sweeper starts the run, once, also after the hold", async () => {
    const a = seed.accounts[2];
    // The other tests must have paid by now: the armed fault hits the next start.
    await wait(5000);
    await hook("fault", { point: "after_paid_batch_before_workflow_start", count: 1 });
    const o = await buy(a, "lost-start");
    await wait(Math.max(0, o.holdLeft()) + 3000);
    assert.ok(["paid", "in_hold"].includes(await status(a, o.id)), "without a run the order waits");
    assert.equal((await creates(o.id)).length, 0);
    for (let i = 0; i < 2; i++) await hook("tick", { driver: "auto", advance_s: 3600 });
    await reach(a, o.id, "in_production", 30_000);
    await hook("tick", { driver: "auto", advance_s: 3600 });
    assert.equal((await creates(o.id)).length, 1);
  });

  engine("two prints from the cart (#89): one payment, one run and one supplier order with both, each file by its own address", async () => {
    const a = seed.accounts[4];
    const items = [{ proof_id: a.proofId, quantity: 1 }, { proof_id: a.proofId2, quantity: 2 }];
    for (const i of items) await ok(call("PUT", `/v1/cart/items/${i.proof_id}`, { cookie: a.cookie, body: { quantity: i.quantity } }));
    const o = await buy(a, "cart", { items });
    assert.equal(o.quote.item.amount_minor, o.quote.lines.reduce((n, l) => n + l.unit_minor * l.quantity, 0));
    assert.deepEqual((await ok(call("GET", "/v1/cart", { cookie: a.cookie }))).items, []);
    await reach(a, o.id, "in_production", HOLD_MS + 30_000);
    const sent = await creates(o.id);
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].copies, sent[0].more_items.map((i) => i.copies)], [1, [2]]);
    const urls = [sent[0].asset_url, sent[0].more_items[0].asset_url];
    assert.notEqual(urls[0], urls[1]);
    for (const u of urls) assert.equal((await call("GET", new URL(u).pathname)).status, 200);
  });

  engine("cancelled during the hold: the run ends without a supplier order", async () => {
    const a = seed.accounts[3];
    const o = await buy(a, "cancel");
    const r = await ok(call("POST", `/v1/orders/${o.id}/cancel`, { cookie: a.cookie, body: { reason_code: "changed_mind" }, headers: { "Idempotency-Key": crypto.randomUUID() } }), [200, 202]);
    assert.equal(r.outcome, "cancelled");
    await wait(Math.max(0, o.holdLeft()) + 6000);
    assert.equal((await creates(o.id)).length, 0);
    assert.ok(["cancelled", "refund_pending", "refunded"].includes(await status(a, o.id)));
  });
});
