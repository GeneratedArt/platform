// REL-502b (#62): write-ahead submit, lookup-before-create, kill and retry,
// payload allow-list, asset token route, callback re-fetch.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, seedSession, seedAccount } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, TOKEN_KEY, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier(); // dedupe: false — the mock never dedupes creates
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const sjob = (t) => t.db.q("SELECT * FROM supplier_jobs WHERE job_id = ?", t.jobId)[0];
const ordersFor = (t) => [...sup.orders.values()].filter((o) => o.reference === t.jobId);

test("submit: queued -> submitting -> submitted, one supplier order, reference = job id", async () => {
  const t = await paidOrder();
  assert.equal(job(t).state, "queued");
  const r = await W.submitJob(t.env, t.jobId);
  assert.equal(r.state, "submitted");
  assert.equal(job(t).state, "submitted");
  assert.equal(job(t).supplier_order_id, r.supplier_order_id);
  const s = sjob(t);
  assert.equal(s.supplier_order_id, r.supplier_order_id);
  assert.equal(s.reference, t.jobId);
  assert.equal(s.stage, "accepted");
  assert.equal(s.submit_attempts, 1);
  assert.equal(ordersFor(t).length, 1);
  // Lookup before create, every time.
  const ops = sup.calls.map((c) => c.op).filter((o) => o !== "quote");
  assert.deepEqual(ops, ["findOrdersByReference", "createOrder"]);
  assert.equal(sup.calls.find((c) => c.op === "createOrder").input.opts.idempotencyKey, t.jobId);
});

test("payload allow-list: reference, sku, copies, sizing, URLs, method, recipient only; no email, order number or ids", async () => {
  const t = await paidOrder();
  await W.submitJob(t.env, t.jobId);
  const p = sup.calls.find((c) => c.op === "createOrder").input.payload;
  assert.deepEqual(Object.keys(p).sort(), [...W.PAYLOAD_KEYS].sort());
  assert.deepEqual(Object.keys(p.recipient).sort(), ["city", "country", "line1", "line2", "name", "postal_code", "region"]);
  assert.equal(p.copies, 1);
  assert.equal(p.sku, "SYN-GICLEE-30X40-EU");
  const s = JSON.stringify(p);
  const order = t.db.q("SELECT public_number FROM orders WHERE id = ?", t.orderId)[0];
  for (const leak of [t.email, order.public_number, t.orderId, t.account, t.proof.pieceId, t.proof.proofId, "@"]) assert.ok(!s.includes(leak), leak);
  assert.match(p.asset_url, /^https:\/\/api\.example\.test\/v1\/supplier\/assets\/[A-Za-z0-9_-]{43}$/);
  assert.match(p.callback_url, /^https:\/\/api\.example\.test\/v1\/webhooks\/supplier\/[A-Za-z0-9_-]{43}$/);
  // No token in plain text in the database.
  const tok = p.asset_url.split("/").pop();
  assert.ok(!JSON.stringify(t.db.q("SELECT * FROM supplier_jobs")).includes(tok));
});

test("repeated submit returns the stored result and never creates again", async () => {
  const t = await paidOrder();
  const a = await W.submitJob(t.env, t.jobId);
  const b = await W.submitJob(t.env, t.jobId);
  assert.deepEqual(a, b);
  assert.equal(sup.count("createOrder"), 1);
  assert.equal(ordersFor(t).length, 1);
});

test("kill between supplier create and persist: next attempt finds it by reference; one supplier order", async () => {
  const t = await paidOrder({ env: { FAULT_INJECT: "after_supplier_create_before_persist" } });
  await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "supplier_unavailable");
  assert.equal(job(t).state, "submitting");
  assert.equal(ordersFor(t).length, 1);
  t.env.FAULT_INJECT = undefined;
  // A live lease blocks a second actor; a stale one lets the retry resume.
  await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "supplier_unavailable");
  const r = await W.submitJob(t.env, t.jobId, { leaseSeconds: 0 });
  assert.equal(r.state, "submitted");
  assert.equal(ordersFor(t).length, 1);
  assert.equal(sup.count("createOrder"), 1);
  assert.equal(sjob(t).supplier_order_id, ordersFor(t)[0].id);
});

test("create timeout and lookup error leave `submitting`; the retry creates exactly once", async () => {
  for (const fault of ["supplier_create_timeout", "supplier_lookup_error"]) {
    sup = new W.MockSupplier();
    W.resetMockSupplier(sup);
    const t = await paidOrder({ env: { FAULT_INJECT: fault } });
    await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "supplier_unavailable");
    assert.equal(job(t).state, "submitting", fault);
    assert.equal(ordersFor(t).length, 0);
    t.env.FAULT_INJECT = undefined;
    assert.equal((await W.submitJob(t.env, t.jobId, { leaseSeconds: 0 })).state, "submitted");
    assert.equal(ordersFor(t).length, 1, fault);
  }
});

test("faults are ignored in production", async () => {
  const t = await paidOrder({ env: { FAULT_INJECT: "supplier_create_timeout" } });
  t.env.ENVIRONMENT = "production";
  t.env.SUPPLIER = "mock";
  // The mock itself is refused in production, so a supplier client is passed in.
  const r = await W.submitJob(t.env, t.jobId, { payments: new W.FakePayments() }, sup);
  assert.equal(r.state, "submitted");
});

test("concurrent submits: one create", async () => {
  const t = await paidOrder();
  const rs = await Promise.allSettled(Array.from({ length: 10 }, () => W.submitJob(t.env, t.jobId)));
  assert.ok(rs.some((r) => r.status === "fulfilled" && r.value.state === "submitted"));
  assert.equal(sup.count("createOrder"), 1);
  assert.equal(ordersFor(t).length, 1);
});

test("two supplier orders found for one reference: alert, stop, no create", async () => {
  W.mockAlerts.length = 0;
  const t = await paidOrder({ env: { FAULT_INJECT: "after_supplier_create_before_persist", ALERT_MOCK: "1" } });
  await assert.rejects(W.submitJob(t.env, t.jobId));
  // Someone created a second order with the same reference at the supplier.
  const first = ordersFor(t)[0];
  sup.orders.set("so_dup", { ...structuredClone(first), id: "so_dup" });
  t.env.FAULT_INJECT = undefined;
  const r = await W.submitJob(t.env, t.jobId, { leaseSeconds: 0 });
  assert.equal(r.failure_code, "supplier_duplicate_order");
  assert.deepEqual(W.mockAlerts.map((a) => [a.summary, a.severity, a.fields.job_id]), [["supplier_duplicate_order", "page", t.jobId]]);
  assert.equal(sup.count("createOrder"), 1);
});

test("master missing or hash differs: no supplier call; kill switch; cancelled job", async () => {
  let t = await paidOrder({ masterInBucket: false });
  await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "master_unavailable");
  t = await paidOrder({ masterInBucket: false });
  await t.bucket.put(t.snap.ordered_master_key, new TextEncoder().encode("other bytes"));
  await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "master_unavailable");
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(job(t).state, "queued");
  t = await paidOrder({ env: { SUPPLIER_SUBMIT_ENABLED: "0" } });
  await assert.rejects(W.submitJob(t.env, t.jobId), (e) => e.code === "supplier_submit_disabled");
  t = await paidOrder();
  t.db.raw.prepare("UPDATE production_jobs SET state = 'cancel_requested' WHERE id = ?").run(t.jobId);
  assert.deepEqual(await W.submitJob(t.env, t.jobId), { state: "cancelled" });
  assert.equal(sup.count("findOrdersByReference"), 0);
});

test("supplier rejects (address): job held (fixable, #67) with failure_class, no retry creates", async () => {
  const t = await paidOrder();
  sup.skus["SYN-GICLEE-30X40-EU"].countries = ["FR"];
  const r = await W.submitJob(t.env, t.jobId);
  assert.deepEqual(r, { state: "on_hold", failure_class: "address" });
  assert.equal(job(t).state, "held");
  assert.equal(sjob(t).failure_class, "address");
  assert.equal((await W.submitJob(t.env, t.jobId)).state, "on_hold");
  assert.equal(sup.count("createOrder"), 1);
});

test("refreshJob: stages only rise, events dedupe, shipments upsert, job follows", async () => {
  const t = await paidOrder();
  const { supplier_order_id: so } = await W.submitJob(t.env, t.jobId);
  sup.advance(so, "in_production");
  let r = await W.refreshJob(t.env, t.jobId, "poll");
  assert.deepEqual([r.stage, r.changed], ["in_production", true]);
  assert.equal(job(t).state, "in_production");
  r = await W.refreshJob(t.env, t.jobId, "poll");
  assert.equal(r.changed, false);
  sup.advance(so, "shipped", { id: "shp_1" });
  r = await W.refreshJob(t.env, t.jobId, "callback");
  assert.deepEqual([r.stage, r.shipments], ["shipped", 1]);
  await W.refreshJob(t.env, t.jobId, "poll");
  assert.equal(t.db.q("SELECT count(*) n FROM shipments")[0].n, 1);
  assert.deepEqual(JSON.parse(job(t).tracking_json).number, "SYN000000001");
  // A stale read (supplier reports an earlier stage) never lowers it.
  sup.advance(so, "in_production");
  r = await W.refreshJob(t.env, t.jobId, "poll");
  assert.deepEqual([r.stage, r.changed], ["shipped", false]);
  assert.equal(sjob(t).stage_rank, 30);
  assert.equal(job(t).state, "shipped");
  assert.throws(() => t.db.raw.prepare("UPDATE supplier_jobs SET stage_rank = 10 WHERE job_id = ?").run(t.jobId), /stage_regression/);
  const ev = t.db.q("SELECT stage, shipment_id FROM supplier_events WHERE job_id = ? ORDER BY observed_at, stage", t.jobId).map((e) => `${e.stage}/${e.shipment_id}`);
  assert.deepEqual(ev.sort(), ["accepted/", "in_production/", "shipped/", "shipped/shp_1"].sort());
  sup.flag(so, { cancelled: true, has_issue: true });
  r = await W.refreshJob(t.env, t.jobId, "poll");
  assert.deepEqual([r.supplier_cancelled, r.has_issue], [true, true]);
});

test("asset route: streams the ordered master with fixed headers; one 404 body for every refusal", async () => {
  W.mockAlerts.length = 0;
  const t = await paidOrder({ env: { ALERT_MOCK: "1" } });
  const { supplier_order_id: so } = await W.submitJob(t.env, t.jobId);
  const url = sup.orders.get(so).payload.asset_url;
  const path = new URL(url).pathname;
  const r = await t.call("GET", path, { origin: null });
  assert.equal(r.status, 200);
  assert.equal(r.text, new TextDecoder().decode(MASTER_BYTES));
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("content-disposition"), "attachment; filename=print-file.png");
  assert.equal(r.headers.get("content-type"), "image/png");
  const h = await t.call("HEAD", path, { origin: null });
  assert.equal(h.status, 200);
  assert.equal(h.text, "");
  const strip = (x) => { const { request_id, ...rest } = x.json; return rest; };
  const refusals = [];
  refusals.push(await t.call("GET", "/v1/supplier/assets/" + "A".repeat(43), { origin: null }));
  refusals.push(await t.call("GET", "/v1/supplier/assets/short", { origin: null }));
  // Hash differs from the one recorded at submit.
  await t.bucket.put(t.snap.ordered_master_key, new TextEncoder().encode("tampered"));
  const logs = JSON.stringify(await captureLogs(async () => refusals.push(await t.call("GET", path, { origin: null }))));
  assert.deepEqual(W.mockAlerts.map((a) => [a.summary, a.severity]), [["master_hash_mismatch", "page"]]);
  assert.ok(!logs.includes(path.split("/").pop()), "token never logged");
  await t.bucket.put(t.snap.ordered_master_key, MASTER_BYTES);
  // Terminal job.
  for (const state of ["delivered", "cancelled", "failed"]) {
    t.db.raw.prepare("UPDATE production_jobs SET state = ? WHERE id = ?").run(state, t.jobId);
    refusals.push(await t.call("GET", path, { origin: null }));
  }
  t.db.raw.prepare("UPDATE production_jobs SET state = 'submitted' WHERE id = ?").run(t.jobId);
  await t.bucket.delete(t.snap.ordered_master_key);
  refusals.push(await t.call("GET", path, { origin: null }));
  for (const x of refusals) {
    assert.equal(x.status, 404);
    assert.deepEqual(strip(x), { error: "not_found" });
  }
  // A token for another purpose (the callback token) is not an asset token.
  const cb = sup.orders.get(so).payload.callback_url.split("/").pop();
  assert.equal((await t.call("GET", `/v1/supplier/assets/${cb}`, { origin: null })).status, 404);
  // A token nobody was given yet.
  const v2 = await W.deriveToken(TOKEN_KEY, "asset", t.jobId, 2);
  assert.equal((await t.call("GET", `/v1/supplier/assets/${v2}`, { origin: null })).status, 404);
});

test("raising token_version revokes the URLs already sent; the next submit sends new ones that work", async () => {
  const t = await paidOrder();
  const at = (u) => new URL(u).pathname;
  let old;
  sup.script.createOrder = ({ payload }) => { old = payload; throw new W.SupplierError("rejected", "address", 400); };
  await W.submitJob(t.env, t.jobId); // held, to be sent again
  delete sup.script.createOrder;
  assert.equal((await t.call("GET", at(old.asset_url), { origin: null })).status, 200);
  t.db.raw.exec("UPDATE supplier_jobs SET token_version = 2");
  assert.equal((await t.call("GET", at(old.asset_url), { origin: null })).status, 404);
  assert.equal((await t.call("POST", at(old.callback_url), { origin: null, body: "{}" })).status, 404);
  t.db.raw.exec("UPDATE production_jobs SET state = 'queued'");
  const again = sup.orders.get((await W.submitJob(t.env, t.jobId)).supplier_order_id).payload;
  assert.notEqual(again.asset_url, old.asset_url);
  assert.equal((await t.call("GET", at(again.asset_url), { origin: null })).status, 200);
  assert.equal((await t.call("POST", at(again.callback_url), { origin: null, body: "{}" })).status, 200);
  assert.equal((await t.call("GET", at(old.asset_url), { origin: null })).status, 404);
});

test("an asset token serves its own job's file only", async () => {
  const a = await paidOrder();
  const pa = sup.orders.get((await W.submitJob(a.env, a.jobId)).supplier_order_id).payload;
  const b = await paidOrder();
  await W.submitJob(b.env, b.jobId);
  assert.equal((await b.call("GET", new URL(pa.asset_url).pathname, { origin: null })).status, 404);
});

test("callback: three identical ones make one event and one shipment; after a failed re-fetch the supplier's retry is not skipped", async () => {
  const t = await paidOrder();
  const { supplier_order_id: so } = await W.submitJob(t.env, t.jobId);
  const path = new URL(sup.orders.get(so).payload.callback_url).pathname;
  const post = () => t.call("POST", path, { origin: null, body: "{}" });
  sup.advance(so, "shipped", { id: "shp_1" });
  sup.script.getOrder = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await post()).status, 502);
  delete sup.script.getOrder;
  for (let i = 0; i < 3; i++) {
    assert.equal((await post()).status, 200);
    t.env.RATE_LIMIT = new t.env.RATE_LIMIT.constructor(); // past the 30 s throttle
  }
  assert.equal(sjob(t).stage, "shipped");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM shipments")[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM supplier_events WHERE stage = 'shipped' AND shipment_id <> ''")[0].n, 1);
});

test("asset route rate limit 60/min per token; 503 without a bucket", async () => {
  const t = await paidOrder();
  const { supplier_order_id: so } = await W.submitJob(t.env, t.jobId);
  const path = new URL(sup.orders.get(so).payload.asset_url).pathname;
  const statuses = new Set();
  for (let i = 0; i < 122; i++) statuses.add((await t.call("HEAD", path, { origin: null })).status);
  assert.ok(statuses.has(429));
  t.env.CONSUMER_BUCKET = undefined;
  assert.equal((await t.call("GET", path, { origin: null })).status, 503);
});

test("callback: body ignored, re-fetch runs, 30 s throttle, 404 unknown, 413 too large, 502 when the re-fetch fails", async (ctx) => {
  const now = Date.now();
  ctx.mock.method(Date, "now", () => now); // two calls either side of a 30 s boundary are both let through
  const t = await paidOrder();
  const { supplier_order_id: so } = await W.submitJob(t.env, t.jobId);
  const path = new URL(sup.orders.get(so).payload.callback_url).pathname;
  sup.advance(so, "in_production");
  // A forged body claiming delivery changes nothing: only the re-fetch counts.
  let r = await t.call("POST", path, { origin: null, body: { status: "delivered", shipments: [{ tracking: "FAKE" }] } });
  assert.deepEqual([r.status, r.json.ok], [200, true]);
  assert.equal(sjob(t).stage, "in_production");
  const gets = sup.count("getOrder");
  r = await t.call("POST", path, { origin: null, body: "{}" });
  assert.equal(r.status, 200);
  assert.equal(sup.count("getOrder"), gets, "throttled");
  assert.equal((await t.call("POST", "/v1/webhooks/supplier/" + "B".repeat(43), { origin: null, body: "{}" })).status, 404);
  assert.equal((await t.call("POST", path, { origin: null, body: "x".repeat(65 * 1024) })).status, 413);
  t.env.RATE_LIMIT = new (t.env.RATE_LIMIT.constructor)();
  sup.script.getOrder = () => { throw new W.SupplierError("unavailable"); };
  r = await t.call("POST", path, { origin: null, body: "{}" });
  assert.deepEqual([r.status, r.json.error], [502, "supplier_unavailable"]);
  assert.equal(t.db.q("SELECT count(*) n FROM sqlite_master WHERE sql LIKE '%callback_body%'")[0].n, 0);
});

test("logs during submit carry no recipient, email, token or URL", async () => {
  const t = await paidOrder({ env: { FAULT_INJECT: "supplier_create_timeout" } });
  const logs = JSON.stringify(await captureLogs(async () => {
    await assert.rejects(W.submitJob(t.env, t.jobId));
    t.env.FAULT_INJECT = undefined;
    await W.submitJob(t.env, t.jobId, { leaseSeconds: 0 });
  }));
  for (const s of [t.email, "Musterstra", "10115", "Käuferin", "api.example.test", TOKEN_KEY]) assert.ok(!logs.includes(s), s);
  assert.ok(logs.includes("supplier_job_submitted"));
});
