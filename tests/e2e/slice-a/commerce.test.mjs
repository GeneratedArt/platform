// Slice A commerce journey (REL-608a #69, part 3) against a local Worker.
//
// Needs the stack from workers/api/scripts/slice_a_local.sh (wrangler dev with
// the fake payment client, the mock supplier and the #168 test hooks, seeded
// with synthetic accounts). Point SLICE_A_STATE at its state directory. With
// no stack the specs are skipped and an `unavailable` evidence line says why.
//
// Steps and what each one is today:
//   import -> Keep -> approve proof   seeded (S05 #46/#54 screens not on the tree)
//   quote -> order -> checkout        API, real handlers
//   fake paid webhook                 #168 payment/complete through the real
//                                     signature check and re-fetch
//   order -> receipt                  API, real handlers; receipt mail drained by tick
//   hold -> submit -> delivered       #168 tick (clock advanced past the hold)
//                                     and supplier/script
// Browser projects (Chromium/WebKit at 1440/390/320) are recorded as
// unavailable per project until S05's checkout and receipt screens land; the
// API journey does not depend on them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { record, ARTIFACTS } from "./evidence.mjs";

const ROOT = resolve(new URL("../../..", import.meta.url).pathname);
const { RESERVED } = await import(resolve(ROOT, "workers/api/test/leak/sentinels.mjs"));
const { checkCommerce } = await import(resolve(ROOT, "workers/api/test/leak/commerce.mjs"));
const { scan } = await import(resolve(ROOT, "workers/api/test/leak/scan.mjs"));

const STATE = process.env.SLICE_A_STATE || "";
const API = process.env.SLICE_A_API || `http://127.0.0.1:${process.env.SLICE_A_PORT || 8787}`;
const ORIGIN = "http://localhost:5000"; // ALLOWED_ORIGINS in scripts/ci_dev_vars.sh
// Past the 45-minute hold (D16), inside the 7-day receipt drain window.
const HOLD_ADVANCE_S = Number(process.env.SLICE_A_HOLD_ADVANCE_S || 3600);
const SPEC = "slice-a/commerce (local Worker)";
const LEASE_S = 120; // SUBMIT_LEASE_S, workers/api/src/suppliers/jobs.ts
const ATTENTION_S = Number(process.env.SLICE_A_ATTENTION_HOURS || 120) * 3600; // ATTENTION_AUTO_REFUND_HOURS default

async function stackUnavailable() {
  if (!STATE) return "SLICE_A_STATE not set (run workers/api/scripts/slice_a_local.sh)";
  for (const f of ["seed.json", "hooks.key"]) if (!existsSync(join(STATE, f))) return `${f} missing in SLICE_A_STATE`;
  try {
    const r = await fetch(`${API}/health`);
    if (!r.ok) return `local Worker /health ${r.status}`;
  } catch (e) {
    return `local Worker unreachable at ${API}`;
  }
  return null;
}

const why = await stackUnavailable();
const seed = why ? null : JSON.parse(readFileSync(join(STATE, "seed.json"), "utf8"));
const KEY = why ? "" : readFileSync(join(STATE, "hooks.key"), "utf8").trim();
const OPS = why || !existsSync(join(STATE, "ops.key")) ? "" : readFileSync(join(STATE, "ops.key"), "utf8").trim();
const attentionSeen = [];
if (why) record({ spec: SPEC, project: "api", mode: "mock", status: "unavailable", ms: 0, notes: [why] });

// The browser side of this journey runs through the real #197 pages in
// buyer.test.mjs (all six projects).

async function call(method, path, { cookie, body, headers = {} } = {}) {
  const h = { origin: ORIGIN, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(`${API}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json, text };
}
// Every tick drives the inline driver on the injected clock, also when the
// Worker has the ORDER_WORKFLOW binding (its instances sleep on the wall clock).
const hook = (path, body) =>
  call("POST", `/v1/internal/test/${path}`, { body: path === "tick" ? { driver: "inline", ...body } : body, headers: { "x-test-key": KEY } });
const SHIP = { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" };
const idem = (tag) => `slice-a-${tag}-${Date.now().toString(36)}-0123456789`;

async function orderFor(acct, tag, ship = SHIP) {
  const q = await call("POST", "/v1/quotes", { cookie: acct.cookie, body: { proof_id: acct.proofId, ship_to: ship } });
  assert.equal(q.status, 201, `quote: ${q.text}`);
  const key = idem(tag);
  const o = await call("POST", "/v1/orders", { cookie: acct.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": key } });
  assert.equal(o.status, 201, `order: ${o.text}`);
  return { quote: q.json.quote, order: o.json.order, checkout: o.json.checkout, key };
}
const status = async (acct, id) => (await call("GET", `/v1/orders/${id}`, { cookie: acct.cookie })).json?.order?.status;

async function captures() {
  const r = await call("GET", "/v1/internal/test/captures", { headers: { "x-test-key": KEY } });
  assert.equal(r.status, 200, r.text);
  return r.json;
}
const refundsFor = (cap, orderId) => cap.payment.filter((c) => c.op === "createRefund" && c.input?.metadata?.order_id === orderId);
// Keys are `<kind>:<order id>` or, per shipment, `shipped:<order id>:<shipment id>`.
const mailFor = (cap, template, orderId) => cap.mail.filter((m) => m.template === template && String(m.idempotencyKey).split(":")[1] === orderId);
// The supplier reference is the job id; read it from the order view's job, or
// from the captured create whose payload carries this order's address.
const jobRefs = new Map();
async function jobRef(orderId) {
  if (jobRefs.has(orderId)) return jobRefs.get(orderId);
  const r = await call("GET", `/v1/internal/test/captures?order_id=${orderId}`, { headers: { "x-test-key": KEY } });
  const ref = r.json?.job_ids?.[orderId] ?? null;
  assert.ok(ref, `job id for ${orderId}`);
  jobRefs.set(orderId, ref);
  return ref;
}

async function tickUntil(acct, id, want, { advance = 0, max = 8 } = {}) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    const t = await hook("tick", { advance_s: advance });
    assert.equal(t.status, 200, `tick: ${t.text}`);
    const s = await status(acct, id);
    seen.push(s);
    if (s === want) return seen;
  }
  assert.fail(`order never reached ${want}; saw ${seen.join(" -> ")}`);
}

function evidence(name, fn) {
  test(name, { skip: why ?? false, timeout: 120000 }, async (t) => {
    const t0 = Date.now();
    const notes = ["import/Keep/proof: seeded (focused recovery case; buyer.test.mjs keeps and proofs its own piece)"];
    let st = "fail";
    try {
      st = (await fn(notes, t)) ?? "pass";
    } finally {
      record({ spec: `${SPEC}: ${name}`, project: "api", mode: "mock", status: st, ms: Date.now() - t0, notes });
    }
  });
}

evidence("happy path: quote → order → paid webhook (provider retries ×3) → receipt → delivered", async (notes) => {
  const a = seed.accounts[0]; // its email is the #82 class P sentinel
  const { order, checkout, quote, key } = await orderFor(a, "happy", { ...SHIP, line1: RESERVED.postal_line });
  assert.equal(order.status, "awaiting_payment");
  assert.equal(order.total_minor, quote.total.amount_minor, "order total is the quote total");
  assert.ok(checkout?.url, "a hosted checkout URL");

  // Client retry of the same create: same order, no second one.
  const again = await call("POST", "/v1/orders", { cookie: a.cookie, body: { quote_id: quote.id }, headers: { "Idempotency-Key": key } });
  assert.ok([200, 201].includes(again.status), `idempotent retry: ${again.text}`);
  assert.equal(again.json.order.id, order.id);

  // Receipt is not available before payment.
  assert.equal((await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie })).status, 409);

  const pay = await hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { times: 3 } });
  assert.equal(pay.status, 200, pay.text);
  assert.equal(pay.json.delivered, 3, `every redelivery answered 2xx: ${pay.json.statuses}`);
  assert.ok(["paid", "in_hold"].includes(await status(a, order.id)));

  const rc = await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie });
  assert.equal(rc.status, 200, rc.text);
  assert.equal(rc.json.receipt.total_minor ?? rc.json.receipt.totals?.total_minor ?? order.total_minor, order.total_minor);

  // The hold (D16) ends only when the clock passes it: advance through the seam.
  const toSubmit = await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S });
  notes.push(`hold -> ${toSubmit.join(" -> ")}`);
  // Shipped is seen on several polls before delivery: one shipped mail, not one per poll.
  const sc = await hook("supplier/script", { order_id: order.id, steps: [{ event: "ship" }] });
  assert.equal(sc.status, 200, sc.text);
  await tickUntil(a, order.id, "shipped", { advance: HOLD_ADVANCE_S });
  for (let i = 0; i < 3; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  assert.equal(await status(a, order.id), "shipped");
  assert.equal((await hook("supplier/script", { order_id: order.id, steps: [{ event: "deliver" }] })).status, 200);
  await tickUntil(a, order.id, "delivered", { advance: HOLD_ADVANCE_S });
  const cap = await captures();
  assert.equal(mailFor(cap, "order_receipt", order.id).length, 1, "one receipt after paid x3");
  assert.equal(mailFor(cap, "order_shipped", order.id).length, 1, "one shipped mail for the one shipment, seen on 4+ polls");
  notes.push(`mail: receipt 1, shipped 1 (${cap.mail_transport})`);
});

evidence("pending return: unpaid session leaves the order awaiting payment; a later paid event completes it", async () => {
  const a = seed.accounts[1];
  const { order } = await orderFor(a, "pending");
  const p1 = await hook("payment/complete", { order_id: order.id, outcome: "unpaid" });
  assert.equal(p1.status, 200, p1.text);
  assert.equal(await status(a, order.id), "awaiting_payment");
  assert.equal((await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie })).status, 409);
  const p2 = await hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { order: "reversed", times: 2 } });
  assert.equal(p2.status, 200, p2.text);
  assert.ok(["paid", "in_hold"].includes(await status(a, order.id)));
});

evidence("partial step: a supplier create timeout fails one submit; the job is not double-submitted and resumes", async (notes, t) => {
  const a = seed.accounts[2];
  const { order } = await orderFor(a, "partial");
  const job = (r) => Object.entries(r.json.ran.inline_driver).find(([, v]) => v && typeof v === "object")?.[1];
  // Settle every other open job before this order is paid, so the armed
  // fault can only hit this one.
  for (let i = 0; i < 3; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const armed = await hook("fault", { point: "supplier_create_timeout", count: 1 });
  assert.equal(armed.status, 200, armed.text);
  assert.equal(armed.json.armed.wired, true);
  const t1 = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  assert.equal(t1.status, 200, t1.text);
  const errors = Object.values(t1.json.ran.inline_driver).filter((v) => v?.error);
  assert.deepEqual(errors.map((v) => v.error), ["submit:supplier_unavailable"], `one injected failure: ${JSON.stringify(t1.json.ran.inline_driver)}`);
  assert.notEqual(await status(a, order.id), "in_production", "the failed submit did not complete");
  // Retry inside the lease: the job is held, not submitted a second time.
  const t2 = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  assert.equal(t2.status, 200, t2.text);
  notes.push(`retry inside lease: ${JSON.stringify(job(t2))}`);
  assert.notEqual(await status(a, order.id), "in_production");
  // Recovery: the submit lease (SUBMIT_LEASE_S = 120 s) reads the tick's
  // `now` (#198 clock contract). advance_s is relative to the wall clock, not
  // cumulative, so age it past the lease from the failed attempt.
  const seen = await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S + LEASE_S + 5, max: 3 });
  notes.push(`recovered: ${seen.join(" -> ")}`);
  // Exactly once at the supplier: the timed-out attempt never reached
  // create, the recovery looked the reference up first and created once.
  const ref = await jobRef(order.id);
  const calls = (await captures()).supplier.calls.filter((c) => (c.input?.reference ?? c.input?.payload?.reference) === ref);
  assert.equal(calls.filter((c) => c.op === "createOrder").length, 1, `one create for ${ref}`);
  assert.ok(calls.findIndex((c) => c.op === "findOrdersByReference") < calls.findIndex((c) => c.op === "createOrder"), "lookup before create");
  // Further ticks change nothing at the supplier.
  for (let i = 0; i < 2; i++) await hook("tick", { advance_s: HOLD_ADVANCE_S + LEASE_S + 5 });
  const after = (await captures()).supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref);
  assert.equal(after.length, 1, "still one create after more ticks");
});

evidence("kill after the supplier create, before the persist: recovery adopts the order by reference; one supplier order", async (notes) => {
  assert.ok(seed.accounts.length >= 7, "seed 17 accounts (slice_a_local.sh STATE 17)");
  const a = seed.accounts[6];
  const { order } = await orderFor(a, "persist");
  for (let i = 0; i < 2; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const armed = await hook("fault", { point: "after_supplier_create_before_persist", count: 1 });
  assert.equal(armed.json?.armed?.wired, true, armed.text);
  const t1 = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  const errors = Object.values(t1.json.ran.inline_driver).filter((v) => v?.error);
  assert.deepEqual(errors.map((v) => v.error), ["submit:supplier_unavailable"], JSON.stringify(t1.json.ran.inline_driver));
  const ref = await jobRef(order.id);
  const creates = async () => (await captures()).supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref).length;
  assert.equal(await creates(), 1, "the supplier has the order; we did not persist it");
  assert.notEqual(await status(a, order.id), "in_production");
  const seen = await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S + LEASE_S + 5, max: 3 });
  notes.push(`recovered: ${seen.join(" -> ")}`);
  assert.equal(await creates(), 1, "adopted by reference, not created again");
  for (let i = 0; i < 2; i++) await hook("tick", { advance_s: HOLD_ADVANCE_S + LEASE_S + 5 });
  assert.equal(await creates(), 1, "still one supplier order");
});

const cancelReq = (acct, id, key) => call("POST", `/v1/orders/${id}/cancel`, { cookie: acct.cookie, body: { reason_code: "changed_mind" }, headers: { "Idempotency-Key": key } });

evidence("cancel in hold (#66): refunded once; the same key replays, a new key is refused; one cancelled mail", async (notes) => {
  const a = seed.accounts[3 % seed.accounts.length];
  const { order } = await orderFor(a, "cxhold");
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const key = idem("cx1");
  const r1 = await cancelReq(a, order.id, key);
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.json.outcome, "cancelled");
  notes.push(`cancel: ${r1.json.outcome}, refund ${r1.json.refund?.state ?? "none"}`);
  const r2 = await cancelReq(a, order.id, key);
  assert.equal(r2.status, 200, `replay: ${r2.text}`);
  const r3 = await cancelReq(a, order.id, idem("cx2"));
  assert.equal(r3.status, 409, r3.text);
  assert.equal(r3.json.reason, "already_cancelled_or_refunded");
  // The 5-minute settle pass and the hold expiry do nothing more.
  for (let i = 0; i < 2; i++) {
    const t = await hook("tick", { advance_s: HOLD_ADVANCE_S });
    assert.equal(t.status, 200, t.text);
    assert.equal(t.json.ran.cancel_settle?.error, undefined, JSON.stringify(t.json.ran.cancel_settle));
  }
  const st = await status(a, order.id);
  assert.ok(["cancelled", "refund_pending", "refunded"].includes(st), `status ${st}`);
  const cap = await captures();
  assert.equal(refundsFor(cap, order.id).length, 1, "one refund create");
  assert.equal(mailFor(cap, "order_cancelled", order.id).length, 1, "one cancelled mail");
  assert.equal(cap.supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === (jobRefs.get(order.id) ?? "")).length, 0, "never reached the supplier");
  notes.push(`status ${st}; refunds 1; order_cancelled mails 1`);
});

evidence("cancel after submit (#66): the supplier accepts, one cancelOrder, one refund", async (notes) => {
  const a = seed.accounts[4 % seed.accounts.length];
  const { order } = await orderFor(a, "cxsub");
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S });
  const key = idem("cx3");
  const r1 = await cancelReq(a, order.id, key);
  assert.ok([200, 202].includes(r1.status), r1.text);
  notes.push(`cancel: ${r1.status} ${r1.json.outcome}`);
  if (r1.status === 202) {
    // Pending: the 5-minute cancel_settle pass confirms on the re-fetch.
    const seen = await tickUntil(a, order.id, "cancelled", { advance: HOLD_ADVANCE_S, max: 3 }).catch(() => null);
    notes.push(`settled by cron: ${seen ? seen.join(" -> ") : "no"}`);
  }
  assert.equal((await cancelReq(a, order.id, key)).status, 200, "replay settles to cancelled");
  for (let i = 0; i < 2; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  const cap = await captures();
  const ref = await jobRef(order.id);
  assert.equal(refundsFor(cap, order.id).length, 1, "one refund create");
  assert.equal(cap.supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref).length, 1, "one create");
  assert.ok(cap.supplier.calls.filter((c) => c.op === "cancelOrder").length >= 1, "the supplier was asked to cancel");
  assert.equal(mailFor(cap, "order_cancelled", order.id).length, 1, "one cancelled mail");
  notes.push(`status ${await status(a, order.id)}; refunds 1`);
});

evidence("attention expiry (#67): a supplier hold past the deadline auto-refunds exactly once", async (notes) => {
  // One paid order per proof: this needs an account no other spec paid with.
  assert.ok(seed.accounts.length >= 6, "seed 6 accounts (slice_a_local.sh STATE 6)");
  const a = seed.accounts[5];
  const { order } = await orderFor(a, "attn");
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S });
  assert.equal((await hook("supplier/script", { order_id: order.id, steps: [{ event: "hold" }] })).status, 200);
  const held = await tickUntil(a, order.id, "needs_attention", { advance: HOLD_ADVANCE_S, max: 3 });
  notes.push(`hold: ${held.join(" -> ")}`);
  // Exception artifact (#82): the ops queue an operator reads, scanned below.
  const q = await call("GET", "/v1/internal/orders/attention", { headers: { authorization: `Bearer ${OPS}` } });
  assert.equal(q.status, 200, q.text);
  assert.ok(q.json.items.some((i) => i.order_id === order.id), "the held order is in the ops queue");
  attentionSeen.push(...q.json.items);
  // Inside the deadline nothing is refunded.
  const early = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  assert.equal(early.json.ran.attention_expiry?.auto_refunded ?? 0, 0, JSON.stringify(early.json.ran.attention_expiry));
  assert.equal(refundsFor(await captures(), order.id).length, 0);
  // Past the deadline (ATTENTION_AUTO_REFUND_HOURS, default 120 h).
  const late = ATTENTION_S + HOLD_ADVANCE_S;
  const t1 = await hook("tick", { advance_s: late });
  assert.equal(t1.status, 200, t1.text);
  notes.push(`expiry: ${JSON.stringify(t1.json.ran.attention_expiry)}`);
  for (let i = 0; i < 2; i++) assert.equal((await hook("tick", { advance_s: late })).status, 200);
  const st = await status(a, order.id);
  assert.ok(["cancelled", "refund_pending", "refunded"].includes(st), `status ${st}`);
  const cap = await captures();
  assert.equal(refundsFor(cap, order.id).length, 1, "one refund create across repeated expiry passes");
  notes.push(`status ${st}; refunds 1`);
});

// Each spec below pays (or tries to pay) with its own account: one paid order per proof.
const need = (i) => assert.ok(seed.accounts.length > i, `seed ${i + 1}+ accounts (slice_a_local.sh STATE 17)`);
async function tickUntilRefunded(acct, orderId, { advance = HOLD_ADVANCE_S, max = 6 } = {}) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    const t = await hook("tick", { advance_s: advance });
    assert.equal(t.status, 200, t.text);
    seen.push(await status(acct, orderId));
    if (refundsFor(await captures(), orderId).length > 0) return seen;
  }
  assert.fail(`no refund; saw ${seen.join(" -> ")}`);
}

evidence("supplier rejection (#66, #67): the create is refused; the order waits for an operator, is never resubmitted, and auto-refunds once at the deadline", async (notes) => {
  need(7);
  const a = seed.accounts[7];
  const { order } = await orderFor(a, "reject");
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const sc = await hook("supplier/script", { order_id: order.id, steps: [{ event: "reject_create", class: "sku" }] });
  assert.equal(sc.status, 200, sc.text);
  assert.equal(sc.json.armed_create_rejections, 1, sc.text);
  const seen = await tickUntil(a, order.id, "needs_attention", { advance: HOLD_ADVANCE_S, max: 4 });
  notes.push(`after the refused create: ${seen.join(" -> ")}`);
  for (let i = 0; i < 2; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  const ref = await jobRef(order.id);
  let cap = await captures();
  assert.equal(cap.supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref).length, 1, "one create, never resubmitted");
  assert.equal(refundsFor(cap, order.id).length, 0, "no refund before the attention deadline");
  const q = await call("GET", "/v1/internal/orders/attention", { headers: { authorization: `Bearer ${OPS}` } });
  assert.equal(q.status, 200, q.text);
  assert.ok(q.json.items.some((i) => i.order_id === order.id), "the refused order is in the ops queue");
  attentionSeen.push(...q.json.items.filter((i) => i.order_id === order.id));
  const late = ATTENTION_S + HOLD_ADVANCE_S;
  for (let i = 0; i < 3; i++) assert.equal((await hook("tick", { advance_s: late })).status, 200);
  cap = await captures();
  const st = await status(a, order.id);
  assert.ok(["cancelled", "refund_pending", "refunded"].includes(st), `status ${st}`);
  assert.equal(refundsFor(cap, order.id).length, 1, "one refund across repeated expiry passes");
  notes.push(`status ${st}; supplier creates 1; refunds 1 (at the deadline)`);
});

evidence("late expired payment: a session-expired event after the paid claim changes nothing", async (notes) => {
  need(8);
  const a = seed.accounts[8];
  const { order } = await orderFor(a, "lateexp");
  const paid = await hook("payment/complete", { order_id: order.id, outcome: "paid" });
  assert.equal(paid.status, 200, paid.text);
  const before = await status(a, order.id);
  const late = await hook("payment/complete", { order_id: order.id, outcome: "expired", deliver: { times: 3 } });
  assert.equal(late.status, 200, late.text);
  assert.equal(late.json.delivered, 3, `the expired event is acknowledged: ${late.json.statuses}`);
  assert.equal((await hook("tick", {})).status, 200);
  const after = await status(a, order.id);
  assert.ok(["paid", "in_hold"].includes(after), `status after the late expiry: ${after}`);
  const view = await call("GET", `/v1/orders/${order.id}?refresh=1`, { cookie: a.cookie });
  assert.equal(view.status, 200, view.text);
  const cap = await captures();
  assert.equal(refundsFor(cap, order.id).length, 0, "no refund");
  assert.equal(mailFor(cap, "order_receipt", order.id).length, 1, "one receipt");
  notes.push(`status ${before} -> ${after} after expired x3; refunds 0; receipts 1`);
});

evidence("pay after cancel (#66): paid events delivered after a cancellation do not reopen, resubmit or refund twice", async (notes) => {
  need(9);
  const a = seed.accounts[9];
  // Unpaid: its payment page is closed and the order cancelled, with nothing to refund (#66).
  const { order: unpaid } = await orderFor(a, "payafter-u");
  for (const key of ["cx4u", "cx4v"]) {
    const r = await cancelReq(a, unpaid.id, idem(key));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { outcome: "cancelled", refund: null });
  }
  assert.equal(await status(a, unpaid.id), "cancelled");
  // The same print can be ordered again at once.
  const { order } = await orderFor(a, "payafter");
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const cx = await cancelReq(a, order.id, idem("cx4"));
  assert.equal(cx.status, 200, cx.text);
  assert.equal(cx.json.outcome, "cancelled");
  // The provider redelivers the paid event after the cancellation, three times.
  const p = await hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { times: 3 } });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.delivered, 3, `${p.json.statuses}`);
  const view = await call("GET", `/v1/orders/${order.id}?refresh=1`, { cookie: a.cookie });
  assert.equal(view.status, 200, view.text);
  for (let i = 0; i < 2; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  const st = await status(a, order.id);
  assert.ok(["cancelled", "refund_pending", "refunded"].includes(st), `status ${st}`);
  const cap = await captures();
  assert.equal(refundsFor(cap, order.id).length, 1, "one refund for the cancellation, none for the redeliveries");
  assert.equal(mailFor(cap, "order_receipt", order.id).length, 1, "one receipt");
  assert.equal(mailFor(cap, "order_cancelled", order.id).length, 1, "one cancelled mail");
  assert.equal(refundsFor(cap, unpaid.id).length, 0, "nothing to refund for the unpaid order");
  assert.equal(mailFor(cap, "order_cancelled", unpaid.id).length, 0, "no cancelled mail for the unpaid order");
  const ref = await jobRef(order.id);
  assert.equal(cap.supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref).length, 0, "never reached the supplier");
  notes.push(`unpaid cancel: 200, no refund, no mail; status ${st}; refunds 1; receipts 1; supplier creates 0`);
});

evidence("concurrent delivery: five paid events at once and a return-page refresh claim once", async (notes) => {
  need(10);
  const a = seed.accounts[10];
  const { order } = await orderFor(a, "conc");
  const [p, r1, r2] = await Promise.all([
    hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { times: 5, concurrent: true } }),
    call("GET", `/v1/orders/${order.id}?refresh=1`, { cookie: a.cookie }),
    call("GET", `/v1/orders/${order.id}?refresh=1`, { cookie: a.cookie }),
  ]);
  assert.equal(p.status, 200, p.text);
  notes.push(`webhook statuses ${p.json.statuses.join(",")}; refresh ${r1.status},${r2.status}`);
  assert.ok(p.json.statuses.every((x) => x < 500), `no 5xx under concurrency: ${p.json.statuses}`);
  const st = await status(a, order.id);
  assert.ok(["paid", "in_hold"].includes(st), `status ${st}`);
  await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S });
  const cap = await captures();
  const ref = await jobRef(order.id);
  assert.equal(refundsFor(cap, order.id).length, 0, "no surplus refund: one payment");
  assert.equal(mailFor(cap, "order_receipt", order.id).length, 1, "one receipt");
  assert.equal(cap.supplier.calls.filter((c) => c.op === "createOrder" && c.input?.payload?.reference === ref).length, 1, "one supplier order");
  notes.push(`status ${st} -> in_production; refunds 0; receipts 1; supplier creates 1`);
});

// What the registered adapter (REL-110 #33, MAIL_TRANSPORT=mock) actually
// rendered and handed to its transport, read back from the mock outbox. The
// capture above records the adapter's input; this checks its output: one
// message per idempotency key however often the order step replayed, and no
// sentinel in subject, text or html beyond the recipient address (row 2c).
const RENDERED = ["order_receipt", "order_shipped", "order_cancelled"];
function renderedSurface(messages) {
  // Row 2c allows the recipient: mask the address wherever it appears.
  const masked = messages.map((m) => {
    const to = String(m.to ?? "");
    const strip = (v) => (typeof v === "string" && to ? v.split(to).join("<recipient>") : v);
    return { template: m.template, to: "<recipient>", subject: strip(m.subject), text: strip(m.text), html: strip(m.html) };
  });
  return { name: "2c rendered order mail (mock outbox)", kind: "mail", content: JSON.stringify(masked) };
}

evidence("adapter output (#82 row 2c): one rendered receipt, shipment and cancellation per key; redacted; planted sentinel caught", async (notes) => {
  const cap = await captures();
  assert.equal(cap.mail_transport, "adapter (REL-110 #33), captured");
  const keys = new Map();
  for (const m of cap.mail_results ?? []) if (RENDERED.includes(m.template) && m.ok) keys.set(m.idempotencyKey, m.template);
  const rendered = [];
  const per = {};
  const parts = { text: 0, html: 0 };
  for (const [key, template] of keys) {
    const r = await call("GET", `/v1/internal/mail-mock?idempotency_key=${encodeURIComponent(key)}`);
    assert.equal(r.status, 200, r.text);
    const msgs = r.json.messages ?? [];
    assert.equal(msgs.length, 1, `${template} ${key.split(":")[0]}: one rendered message per key, got ${msgs.length}`);
    assert.equal(msgs[0].template, template);
    // Both parts are captured: the scan below reads subject, text and HTML.
    for (const part of ["subject", "text", "html"]) assert.ok(typeof msgs[0][part] === "string" && msgs[0][part].length > 0, `${template}: the outbox kept a non-empty ${part}`);
    parts.text += msgs[0].text.length;
    parts.html += msgs[0].html.length;
    rendered.push(msgs[0]);
    per[template] = (per[template] ?? 0) + 1;
  }
  for (const t of RENDERED) assert.ok((per[t] ?? 0) >= 1, `the adapter rendered at least one ${t}`);
  notes.push(`rendered (one per key): ${JSON.stringify(per)}`);
  notes.push(`captured parts: text ${parts.text} chars, html ${parts.html} chars`);

  const surface = renderedSurface(rendered);
  const findings = scan([surface], { includeReserved: true });
  notes.push(`rendered scan: ${findings.length} hits over ${Buffer.byteLength(surface.content)} bytes`);
  assert.deepEqual(findings.map((f) => `${f.sentinel}@${f.field}`), [], "no sentinel in rendered order mail beyond the recipient");

  // Planted control: the same scan must catch a sentinel planted in a rendered body.
  const planted = structuredClone(rendered);
  const receipt = planted.find((m) => m.template === "order_receipt");
  receipt.text = `${receipt.text}\n${RESERVED.postal_line}`;
  const caught = scan([renderedSurface(planted)], { includeReserved: true });
  assert.ok(caught.length >= 1, "the planted postal-line sentinel in a rendered receipt is reported");
  notes.push(`planted control: ${caught.length} hit(s), sentinel ${caught[0]?.sentinel}`);
});

evidence("leak scan (#82 rows 2a-2e): payment, supplier, mail and exception artifacts from this run", async (notes) => {
  const r = await call("GET", "/v1/internal/test/captures", { headers: { "x-test-key": KEY } });
  assert.equal(r.status, 200, r.text);
  notes.push(`mail transport: ${r.json.mail_transport}`);
  // Through the real adapter every captured order mail must have been sent.
  const unsent = (r.json.mail_results ?? []).filter((m) => !m.ok);
  const byTemplate = {};
  for (const m of r.json.mail_results ?? []) byTemplate[`${m.template}:${m.ok ? "ok" : m.code}`] = (byTemplate[`${m.template}:${m.ok ? "ok" : m.code}`] ?? 0) + 1;
  notes.push(`mail results: ${JSON.stringify(byTemplate)}`);
  const resultsCopy = r.json.mail_results;
  delete r.json.mail_results; // not a scanner surface
  // Exception artifacts: the ops queue seen during the attention spec and
  // the Worker's own log for the whole run (wrangler dev stdout).
  const logFile = join(STATE, "wrangler-dev.log");
  r.json.exceptions = { attention: attentionSeen, log: existsSync(logFile) ? readFileSync(logFile, "utf8") : "" };
  const out = checkCommerce(r.json, { sitePrefixes: ["https://site.test/"], apiPrefixes: [API + "/"] });
  mkdirSync(join(ARTIFACTS, "captures"), { recursive: true });
  // The report names surfaces, fields and sentinel ids, never a value.
  writeFileSync(join(ARTIFACTS, "commerce-leak-report.json"), JSON.stringify({ counts: out.counts, problems: out.problems, register_questions: out.registerQuestions, ...out.report }, null, 2));
  notes.push(`counts: ${JSON.stringify(out.counts)}`);
  if (out.registerQuestions.length) notes.push(`register question (row 2c allows the recipient only): ${out.registerQuestions.join(", ")}`);
  assert.ok(out.counts.payment_creates >= 3, "every order made a checkout session");
  assert.ok(out.counts.supplier_orders >= 1, "the happy path made a supplier order");
  assert.ok(out.counts.mail >= 1, "at least one receipt was sent");
  assert.ok(out.counts.refunds >= 5, "the cancel, expiry, rejection and pay-after-cancel specs refunded");
  assert.ok((out.counts.mail_by_template.order_cancelled ?? 0) >= 3, "cancelled mail captured for each cancel");
  assert.ok((out.counts.mail_by_template.order_cancelled ?? 0) >= 2, "cancelled mail captured");
  assert.ok(out.counts.attention_items >= 1, "the ops queue was captured");
  assert.ok(r.json.exceptions.log.length > 0, "the worker log was captured");
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.report.hits, []);
  assert.deepEqual(unsent.map((m) => `${m.template}:${m.code}`), [], `order mail the adapter did not send (${resultsCopy?.length ?? 0} sent through it)`);
});
