// REL-608a (#69) part 2: the test-only routes under /v1/internal/test, over the
// real router, the fake payment client, the mock supplier and the R2 shim.
// Guards first (404 in production and unless enabled, 401 without the key),
// then the journeys the browser suite will drive through them.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES, WEBHOOK_SECRET, TOKEN_KEY, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import { checkCommerce } from "./leak/commerce.mjs";

const W = await loadCommerceWorker();
const KEY = "test-hooks-key-0123456789abcdef";
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  pay = new W.FakePayments();
  W.resetMockSupplier(sup);
  W.resetFakePayments(pay);
  W.resetTestHooks();
});

const BASE = {
  SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft",
  SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY,
  PUBLIC_API_BASE: "https://api.example.test", TEST_HOOKS: "1", TEST_HOOKS_KEY: KEY,
};

let n = 0;
/** An order awaiting payment, its master in the bucket; nothing paid yet. */
async function openOrder(over = {}) {
  const db = commerceDb();
  const bucket = new R2Shim();
  const env = makeEnv({ CONSUMER_DB: db, CONSUMER_BUCKET: bucket, ...BASE, ...over });
  const account = seedMember(db, `h${++n}@example.test`);
  const s = seedSession(db, account);
  const call = caller(W.default, env);
  // the real proofs trigger forbids an UPDATE after approval: the sha is seeded at insert
  const proof = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
  const q = await call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  assert.equal(q.status, 201, q.text);
  const o = await call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `th-${n}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const snap = db.raw.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(orderId);
  await bucket.put(snap.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  const hook = (path, body = {}, key = KEY) => call("POST", `/v1/internal/test${path}`, { origin: null, body, headers: key === null ? {} : { "X-Test-Key": key } });
  const one = (sql) => db.q(sql, orderId)[0];
  return { db, env, call, hook, orderId, one, status: () => one("SELECT status FROM orders WHERE id = ?").status };
}

const ROUTES = [
  ["/payment/complete", { order_id: "x", outcome: "paid" }],
  ["/supplier/script", { order_id: "x", steps: [{ event: "accept" }] }],
  ["/fault", { point: "supplier_create_timeout" }],
  ["/tick", {}],
];
const capturesOf = (t, key = KEY) => t.call("GET", "/v1/internal/test/captures", { origin: null, headers: key === null ? {} : { "X-Test-Key": key } });

test("404 on every hook route in production, even with TEST_HOOKS=1 and the key; an alert is logged", async () => {
  for (const prod of [{ ENVIRONMENT: "production" }, { SENTRY_ENVIRONMENT: "production" }]) {
    const env = makeEnv({ ...BASE, ...prod });
    const call = caller(W.default, env);
    for (const [path, body] of ROUTES) {
      const { result: r, lines } = await captureLogs(() => call("POST", `/v1/internal/test${path}`, { origin: null, body, headers: { "X-Test-Key": KEY } }));
      assert.equal(r.status, 404, `${path} ${JSON.stringify(prod)}`);
      assert.ok(lines.some((l) => l.includes("alert_test_hooks_in_production")));
    }
  }
});

test("404 unless TEST_HOOKS=1 and a 24+ character key are set; 401 with a wrong or missing key", async () => {
  for (const over of [{ TEST_HOOKS: undefined }, { TEST_HOOKS: "0" }, { TEST_HOOKS_KEY: undefined }, { TEST_HOOKS_KEY: "short-key" }]) {
    const call = caller(W.default, makeEnv({ ...BASE, ...over }));
    for (const [path, body] of ROUTES) assert.equal((await call("POST", `/v1/internal/test${path}`, { origin: null, body, headers: { "X-Test-Key": over.TEST_HOOKS_KEY ?? KEY } })).status, 404, `${path} ${JSON.stringify(over)}`);
  }
  const call = caller(W.default, makeEnv(BASE));
  for (const [path, body] of ROUTES) {
    assert.equal((await call("POST", `/v1/internal/test${path}`, { origin: null, body })).status, 401);
    assert.equal((await call("POST", `/v1/internal/test${path}`, { origin: null, body, headers: { "X-Test-Key": KEY.slice(0, -1) + "X" } })).status, 401);
  }
  assert.equal((await call("POST", "/v1/internal/test/nope", { origin: null, body: {}, headers: { "X-Test-Key": KEY } })).status, 404);
});

test("payment routes 404 unless PAYMENT_PROVIDER=fake; supplier routes 404 unless SUPPLIER=mock", async () => {
  const call = caller(W.default, makeEnv({ ...BASE, PAYMENT_PROVIDER: "stripe", SUPPLIER: "prodigi" }));
  const h = { "X-Test-Key": KEY };
  assert.equal((await call("POST", "/v1/internal/test/payment/complete", { origin: null, body: ROUTES[0][1], headers: h })).status, 404);
  assert.equal((await call("POST", "/v1/internal/test/supplier/script", { origin: null, body: ROUTES[1][1], headers: h })).status, 404);
});

test("payment/complete paid, delivered three times through the real webhook: one paid order, one job, one inbox row", async () => {
  const t = await openOrder();
  const r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid", deliver: { times: 3 } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.statuses, [200, 200, 200]);
  assert.equal(r.json.delivered, 3);
  assert.equal(t.status(), "paid");
  assert.equal(t.one("SELECT count(*) n FROM production_jobs WHERE order_id = ?").n, 1);
  assert.equal(t.db.q("SELECT count(*) n FROM webhook_events")[0].n, 1);
  assert.equal(pay.count("retrieveSession") >= 1, true, "the handler re-fetched the session");
});

test("payment/complete with ten concurrent deliveries: exactly one awaiting_payment -> paid transition", async () => {
  const t = await openOrder();
  const r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid", deliver: { times: 10, concurrent: true } });
  assert.equal(r.status, 200);
  assert.ok(r.json.statuses.every((s) => s === 200 || s === 500), r.json.statuses.join());
  assert.equal(t.one("SELECT count(*) n FROM order_events WHERE order_id = ? AND from_status = 'awaiting_payment' AND to_status = 'paid'").n, 1);
  assert.equal(t.one("SELECT count(*) n FROM production_jobs WHERE order_id = ?").n, 1);
});

test("payment/complete expired, declined, unpaid and amount_mismatch", async () => {
  let t = await openOrder();
  let r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "expired" });
  assert.equal(r.json.delivered, 1);
  assert.equal(t.one("SELECT status FROM checkout_attempts WHERE order_id = ?").status, "expired");
  assert.equal(t.status(), "awaiting_payment");

  t = await openOrder();
  r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "declined" });
  assert.deepEqual([r.json.delivered, r.json.statuses], [0, []]);
  assert.equal(pay.sessions.get(r.json.session).status, "open");

  t = await openOrder();
  r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "unpaid" });
  assert.equal(r.json.delivered, 1);
  assert.equal(t.status(), "awaiting_payment");

  t = await openOrder();
  r = await t.hook("/payment/complete", { order_id: t.orderId, outcome: "amount_mismatch" });
  assert.equal(r.json.delivered, 1);
  assert.notEqual(t.status(), "paid");
  assert.equal(t.db.q("SELECT outcome FROM webhook_events")[0].outcome, "unfulfillable");

  assert.equal((await t.hook("/payment/complete", { order_id: t.orderId, outcome: "maybe" })).status, 400);
  assert.equal((await t.hook("/payment/complete", { order_id: "ord_missing", outcome: "paid" })).status, 404);
});

test("tick driver: inline runs the steps even with a Workflow binding; unknown values are refused", async () => {
  const created = [];
  const t = await openOrder({ ORDER_WORKFLOW: { create: async (o) => (created.push(o), { id: o?.id ?? "wf" }), get: async () => ({ status: async () => ({ status: "running" }) }) } });
  await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
  let r = await t.hook("/tick");
  assert.equal(r.json.ran.inline_driver, "workflow_binding_present");
  assert.equal((await t.hook("/tick", { driver: "sideways" })).status, 400);
  r = await t.hook("/tick", { driver: "inline", advance_s: 46 * 60 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { waiting: "supplier", stage: "accepted" });
  assert.equal(t.status(), "in_production");
  assert.equal(sup.count("createOrder"), 1);
});

test("journey: pay, hold, submit, then a supplier script to delivered, all through the hooks", async () => {
  const t = await openOrder();
  await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
  let r = await t.hook("/tick");
  assert.equal(r.status, 200, r.text);
  const [job] = Object.values(r.json.ran.inline_driver);
  assert.equal(job.waiting, "hold");
  assert.equal(sup.count("createOrder"), 0);
  // The "*/5" cron set runs on the injected clock (#198 contract).
  assert.match(r.json.ran.sweeper.run_id, /^swp_/);
  for (const k of ["cancel_settle", "failed_jobs", "attention_expiry"]) assert.ok(k in r.json.ran, k);

  r = await t.hook("/tick", { advance_s: 46 * 60 });
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { waiting: "supplier", stage: "accepted" });
  assert.equal(t.status(), "in_production");
  assert.equal(sup.count("createOrder"), 1);

  r = await t.hook("/supplier/script", { order_id: t.orderId, steps: [{ event: "in_production" }, { after_ms: 1000, event: "ship" }, { after_ms: 2000, event: "deliver" }] });
  assert.deepEqual(r.json, { scheduled: 3, armed_create_rejections: 0, applied_now: 1, unsupported: 0 });
  r = await t.hook("/tick", { advance_s: 47 * 60 });
  assert.equal(r.json.ran.supplier_script.applied, 2);
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { ended: "delivered" });
  assert.equal(t.status(), "delivered");
  assert.equal(sup.count("createOrder"), 1);
});

test("fault: a kill between the supplier response and the persist ends with exactly one supplier order", async () => {
  const t = await openOrder();
  await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
  const a = await t.hook("/fault", { point: "after_supplier_create_before_persist", count: 1 });
  assert.deepEqual(a.json, { armed: { point: "after_supplier_create_before_persist", count: 1, wired: true } });
  assert.equal(await t.env.RATE_LIMIT.get("fault:after_supplier_create_before_persist"), "1");

  let r = await t.hook("/tick", { advance_s: 46 * 60 });
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { error: "submit:supplier_unavailable" });
  assert.equal(sup.count("createOrder"), 1, "the supplier accepted the order before the kill");

  // Within the 120 s submit lease the job is not resumed (S07's submitJob reads
  // the wall clock, which advance_s does not move), so age the lease here.
  r = await t.hook("/tick", { advance_s: 47 * 60 });
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { error: "submit:supplier_unavailable" }, "lease still held");
  assert.equal(sup.count("createOrder"), 1);
  t.db.raw.prepare("UPDATE supplier_jobs SET submitting_at = submitting_at - 121").run();
  r = await t.hook("/tick", { advance_s: 47 * 60 });
  assert.deepEqual(Object.values(r.json.ran.inline_driver)[0], { waiting: "supplier", stage: "accepted" });
  assert.equal(sup.count("createOrder"), 1, "recovered by lookup by reference, not a second create");
  assert.equal(sup.orders.size, 1);

  assert.equal((await t.hook("/fault", { point: "rm_rf" })).status, 400);
  assert.equal((await t.hook("/fault", { point: "mail_fail" })).json.armed.wired, false);
});

test("captures (#82 2a-2c): guarded like every hook; after a delivered journey the payment, supplier and mail captures pass the commerce scan", async () => {
  // The REL-110 adapter (when the tree registers it) sends through the mock transport.
  const t = await openOrder({ MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "synthetic-mail-hmac-key-0123456789abcdef", MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.com,example.test" });
  assert.equal((await capturesOf(t, null)).status, 401);
  assert.equal((await capturesOf(t, "wrong-key-0123456789abcdefgh")).status, 401);
  await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
  await t.hook("/tick", { advance_s: 46 * 60 });
  const r = await capturesOf(t);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("cache-control"), "no-store");
  // #226 registers the REL-110 adapter on main: the capture must wrap it, never stand in for it.
  assert.equal(r.json.mail_transport, "adapter (REL-110 #33), captured");
  assert.ok(r.json.mail.length > 0, "order mail was captured");
  assert.equal(r.json.mail_results.length, r.json.mail.length, "one adapter answer per captured mail");
  assert.deepEqual(r.json.mail_results.filter((m) => !m.ok), [], "the adapter sent every order mail");
  delete r.json.mail_results;
  const scan = checkCommerce(r.json, { sitePrefixes: ["https://generatedart.com/"], apiPrefixes: ["https://api.example.test/"] });
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(scan.findings, []);
  assert.deepEqual(scan.counts, { payment_creates: 1, refunds: 0, supplier_orders: 1, supplier_cancels: 0, mail: 1, mail_by_template: { order_receipt: 1 }, attention_items: 0 });
  assert.equal(r.json.mail[0].template, "order_receipt");

  const off = await openOrder({ TEST_HOOKS: "0" });
  assert.equal((await capturesOf(off)).status, 404);
});

test("supplier/script validates events and waits for an order the supplier does not have yet", async () => {
  const t = await openOrder();
  await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
  assert.equal((await t.hook("/supplier/script", { order_id: t.orderId, steps: [{ event: "teleport" }] })).status, 400);
  assert.equal((await t.hook("/supplier/script", { order_id: t.orderId, steps: [] })).status, 400);
  assert.equal((await t.hook("/supplier/script", { order_id: "ord_missing", steps: [{ event: "accept" }] })).status, 404);
  const r = await t.hook("/supplier/script", { order_id: t.orderId, steps: [{ event: "in_production" }, { event: "refuse_cancel" }] });
  assert.deepEqual(r.json, { scheduled: 2, armed_create_rejections: 0, applied_now: 0, unsupported: 0 }, "nothing applies before submission");
  assert.equal(W.supplierQueue.length, 2);
  const k = await t.hook("/tick", { advance_s: 46 * 60 });
  assert.equal(k.json.ran.supplier_script.waiting, 2, "the order is created by this tick's driver, after the drain");
  const k2 = await t.hook("/tick", { advance_s: 47 * 60 });
  assert.deepEqual(k2.json.ran.supplier_script, { applied: 1, waiting: 0, unsupported: 1 });
  assert.equal(t.status(), "in_production");
});

test("supplier/script reject_create: the mock refuses the next create; sku fails the job, address holds it", async () => {
  for (const [cls, jobState] of [["sku", "failed"], ["address", "held"]]) {
    const t = await openOrder();
    await t.hook("/payment/complete", { order_id: t.orderId, outcome: "paid" });
    assert.equal((await t.hook("/supplier/script", { order_id: t.orderId, steps: [{ event: "reject_create", class: "teleport" }] })).status, 400);
    const r = await t.hook("/supplier/script", { order_id: t.orderId, steps: [{ event: "reject_create", class: cls }] });
    assert.deepEqual(r.json, { scheduled: 0, armed_create_rejections: 1, applied_now: 0, unsupported: 0 });
    const before = sup.count("createOrder");
    await t.hook("/tick", { advance_s: 46 * 60 });
    assert.equal(sup.count("createOrder"), before + 1, "the refused create reached the mock once");
    assert.equal(sup.orders.size, 0, "no supplier order");
    const job = t.db.raw.prepare("SELECT state, last_error_code FROM production_jobs WHERE order_id = ?").get(t.orderId);
    assert.deepEqual([job.state, job.last_error_code], [jobState, `rejected_${cls}`]);
    assert.equal(t.status(), "needs_attention");
  }
});

test("check_test_hooks_config: each production refusal, and the committed production vars pass", async () => {
  const { testHookConfigProblems } = await import("../scripts/check_test_hooks_config.mjs");
  for (const vars of [{ TEST_HOOKS: "1" }, { TEST_HOOKS_KEY: "x".repeat(30) }, { FAULT_INJECT: "supplier_create_timeout" }, { PAYMENT_PROVIDER: "fake" }, { PAYMENT_MODE: "fake" }, { SUPPLIER: "mock" }, { SUPPLIER_MODE: "mock" }]) {
    assert.equal(testHookConfigProblems(vars).length, 1, JSON.stringify(vars));
  }
  assert.deepEqual(testHookConfigProblems({ PAYMENT_PROVIDER: "stripe", SUPPLIER: "prodigi" }), []);
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const r = spawnSync(process.execPath, ["scripts/check_test_hooks_config.mjs"], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
