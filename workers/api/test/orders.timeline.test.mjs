// REL-504 (#68): order timeline data, shipments, delivery basis and the
// member's order list. Mock supplier, fake payments, local D1.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { captureLogs, seedSession, seedMember } from "./helpers/env.mjs";
import { paidOrder, seedOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

import { scan } from "./leak/scan.mjs";
import { DEVICE_LABEL } from "./leak/sentinels.mjs";

const here = dirname(fileURLToPath(import.meta.url));
async function loadTimelineModule() {
  const tmp = mkdtempSync(join(tmpdir(), "ga-tl-"));
  await build({ entryPoints: [join(here, "..", "src", "orders", "timeline.ts")], bundle: true, format: "esm", platform: "node", outfile: join(tmp, "t.mjs"), logLevel: "silent" });
  return import(pathToFileURL(join(tmp, "t.mjs")).href);
}
const TL = await loadTimelineModule();
const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

const base = {
  status: "awaiting_payment", created_at: 1000, paid_at: null, hold_until: null, production_at: null, shipment: null,
  delivered_at: null, delivered_basis: null, attention: null, issues_open: null, under_review: false, cancellation: null, refund: null,
};
const paid = { paid_at: 1100, hold_until: 3800 };
const CASES = [
  ["awaiting_payment", {}, "placed"],
  ["paid", { status: "paid", ...paid }, "paid"],
  ["in_hold", { status: "in_hold", ...paid }, "paid"],
  ["submitting", { status: "submitting", ...paid }, "paid"],
  ["in_production", { status: "in_production", ...paid, production_at: 4000 }, "production"],
  ["shipped", { status: "shipped", ...paid, production_at: 4000, shipment: { carrier: "SynthPost", shipped_at: 9000 } }, "shipped"],
  ["delivered/supplier", { status: "delivered", ...paid, production_at: 4000, shipment: { carrier: "SynthPost", shipped_at: 9000 }, delivered_at: 99000, delivered_basis: "supplier" }, "delivered"],
  ["delivered/estimate", { status: "delivered", ...paid, production_at: 4000, shipment: { carrier: null, shipped_at: 9000 }, delivered_at: 99000, delivered_basis: "estimate" }, "delivered"],
  ["needs_attention", { status: "needs_attention", ...paid, attention: { reason: "address", at: 4100 } }, "paid"],
  ["cancel_requested", { status: "cancel_requested", ...paid, cancellation: { state: "supplier_cancel_pending", at: 4200 } }, "paid"],
  ["cancelled", { status: "cancelled", ...paid, cancellation: { state: "confirmed", at: 4200 } }, "cancelled"],
  ["refund_pending (cancel)", { status: "refund_pending", ...paid, cancellation: { state: "confirmed", at: 4200 }, refund: { state: "pending", at: 4200 } }, "refund"],
  ["refunded", { status: "refunded", ...paid, refund: { state: "done", at: 5000 } }, "refund"],
  ["refund_failed", { status: "refund_failed", ...paid, refund: { state: "failed", at: 5000 } }, "paid"],
  ["paid_unfulfillable", { status: "paid_unfulfillable", ...paid, hold_until: null }, "paid"],
  ["disputed", { status: "disputed", ...paid, production_at: 4000, under_review: true }, "production"],
  ["cancel refused", { status: "in_production", ...paid, production_at: 4000, cancellation: { state: "refused", at: 4300 } }, "production"],
  ["issue reported", { status: "shipped", ...paid, production_at: 4000, shipment: { carrier: "X", shipped_at: 9000 }, issues_open: { at: 9500 } }, "shipped"],
];

for (const [name, over, current] of CASES) {
  test(`buildTimeline ${name}: exactly one current (${current}), every entry labelled`, () => {
    const tl = TL.buildTimeline({ ...base, ...over });
    const cur = tl.filter((e) => e.state === "current");
    assert.equal(cur.length, 1, JSON.stringify(tl));
    assert.equal(cur[0].key, current);
    for (const e of tl) assert.ok(typeof e.label === "string" && e.label.length > 0, `${e.key} label`);
    assert.equal(tl[0].key, "placed");
  });
}

test("buildTimeline: estimate basis says so; supplier basis reads Delivered; shipped carries the carrier", () => {
  const ship = { status: "delivered", ...paid, production_at: 4000, shipment: { carrier: "SynthPost", shipped_at: 9000 }, delivered_at: 99000 };
  const est = TL.buildTimeline({ ...base, ...ship, delivered_basis: "estimate" }).find((e) => e.key === "delivered");
  assert.match(est.label, /Estimated/);
  assert.equal(est.detail, TL.ESTIMATE_SENTENCE);
  const sup = TL.buildTimeline({ ...base, ...ship, delivered_basis: "supplier" });
  assert.equal(sup.find((e) => e.key === "delivered").label, "Delivered");
  assert.equal(sup.find((e) => e.key === "shipped").detail, "Carrier: SynthPost");
  // An ended order shows only reached steps; a live one shows what's next.
  assert.ok(!TL.buildTimeline({ ...base, status: "cancelled", ...paid, cancellation: { state: "confirmed", at: 1 } }).some((e) => e.state === "upcoming"));
  assert.deepEqual(TL.buildTimeline({ ...base, status: "paid", ...paid }).filter((e) => e.state === "upcoming").map((e) => e.key), ["production", "shipped", "delivered"]);
  assert.equal(TL.buildTimeline({ ...base, status: "paid", ...paid }).find((e) => e.key === "paid").until, 3800);
});

test("safeTrackingUrl: https only; javascript:, http: and credentials become null", () => {
  assert.equal(TL.safeTrackingUrl("https://track.example.test/A1"), "https://track.example.test/A1");
  for (const u of ["javascript:alert(1)", "http://track.example.test/A1", "https://u:p@track.example.test/", "not a url", "", null]) assert.equal(TL.safeTrackingUrl(u), null, String(u));
});

const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const ful = (t) => t.db.q("SELECT * FROM job_fulfilment WHERE job_id = ?", t.jobId)[0];
const read = (t, cookie = t.cookie) => t.call("GET", `/v1/orders/${t.orderId}`, { cookie }).then((r) => (assert.equal(r.status, 200, r.text), r.json.order));
const curKey = (o) => o.timeline.find((e) => e.state === "current").key;

test("GET /v1/orders/:id: timeline follows the mock supplier to delivered; shipments and delivery; no supplier detail", async () => {
  const t = await paidOrder();
  let o = await read(t);
  assert.equal(curKey(o), "paid");
  assert.equal(o.timeline.find((e) => e.key === "paid").until, ful(t).hold_until);
  assert.deepEqual(o.shipments, []);
  assert.deepEqual(o.delivery, { estimate: null, delivered_at: null, basis: null });
  assert.ok(o.destination.name, "owner sees the name");
  assert.ok(o.destination.postal_code, "owner sees the postal code");

  const at = ful(t).hold_until + 1;
  await quiet(() => W.tick(t.env, P(t), at));
  o = await read(t);
  assert.equal(curKey(o), "production");
  const soid = job(t).supplier_order_id;
  sup.advance(soid, "shipped", { id: "shp_t", tracking_url: "javascript:alert(1)" });
  await quiet(() => W.tick(t.env, P(t), at + 60));
  o = await read(t);
  assert.equal(curKey(o), "shipped");
  assert.equal(o.shipments.length, 1);
  assert.equal(o.shipments[0].carrier, "SynthPost");
  assert.equal(o.shipments[0].tracking_url, null, "unsafe tracking url is not returned as a link");
  assert.equal(o.shipments[0].tracking_number, "SYN000000001");
  assert.ok(o.delivery.estimate === null || o.delivery.estimate.to >= o.delivery.estimate.from);

  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), at + 86400));
  o = await read(t);
  assert.equal(curKey(o), "delivered");
  assert.equal(o.delivery.basis, "supplier");
  assert.ok(o.delivery.delivered_at);
  assert.equal(o.timeline.find((e) => e.key === "delivered").label, "Delivered");

  const text = JSON.stringify(o);
  for (const bad of [soid, t.jobId, "supplier_order_id", "job_id", "mock", "prodigi", "SYN-GICLEE", "token"]) assert.ok(!text.toLowerCase().includes(String(bad).toLowerCase()), `leaked ${bad}`);
});

test("GET /v1/orders/:id: a grant reader sees city and country only", async () => {
  const t = await paidOrder();
  const other = seedMember(t.db, "grant-reader@example.test");
  const s = seedSession(t.db, other);
  await W.attachOrderGrant(t.env, { accountId: other, orderId: t.orderId, source: "lookup", now: Math.floor(Date.now() / 1000) });
  const o = await read(t, s.cookie);
  assert.equal(o.destination.name, null);
  assert.equal(o.destination.postal_code, null);
  assert.ok(o.destination.city);
  assert.ok(o.destination.country);
});

test("GET /v1/orders: own orders only, newest first, cursor paging, labels; bad cursor 400; no session 401", async () => {
  const t = await paidOrder();
  const r = await t.call("GET", "/v1/orders", { cookie: t.cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.json.orders.length, 1);
  const [o] = r.json.orders;
  assert.deepEqual(Object.keys(o).sort(), ["id", "item", "placed_at", "status", "status_label", "total"]);
  assert.equal(o.id, t.orderId);
  assert.ok(o.status_label.length > 0);
  assert.equal(r.json.next_cursor, null);

  // Another member sees none of them.
  const other = seedMember(t.db, "lister@example.test");
  const s = seedSession(t.db, other);
  const r2 = await t.call("GET", "/v1/orders", { cookie: s.cookie });
  assert.deepEqual(r2.json, { orders: [], next_cursor: null });

  // Paging: 22 more orders for the owner, older than the real one.
  const createdAt = t.db.q("SELECT created_at FROM orders WHERE id = ?", t.orderId)[0].created_at;
  for (let i = 0; i < 22; i++) await seedOrder(t.db, t.account, { now: createdAt - 10 - i });
  const total = t.db.q("SELECT COUNT(*) n FROM orders WHERE account_id = ?", t.account)[0].n;
  const p1 = await t.call("GET", "/v1/orders", { cookie: t.cookie });
  assert.equal(p1.json.orders.length, Math.min(20, total));
  const seen = p1.json.orders.map((x) => x.id);
  assert.equal(seen[0], t.orderId, "newest first");
  assert.equal(total, 23);
  {
    assert.ok(p1.json.next_cursor);
    const p2 = await t.call("GET", `/v1/orders?cursor=${p1.json.next_cursor}`, { cookie: t.cookie });
    assert.equal(p2.json.orders.length, total - 20);
    assert.equal(p2.json.next_cursor, null);
    for (const x of p2.json.orders) assert.ok(!seen.includes(x.id));
  }
  assert.equal((await t.call("GET", "/v1/orders?cursor=%%%", { cookie: t.cookie })).status, 400);
  assert.equal((await t.call("GET", "/v1/orders", {})).status, 401);
});

const matrix = ["awaiting_payment", "paid", "in_hold", "submitting", "in_production", "shipped", "delivered", "needs_attention", "cancel_requested", "cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable", "disputed"];
test("buildTimeline: every order status over every job stage has exactly one current entry and a label on each", () => {
  const stages = {
    none: {}, hold: { hold_until: 3800 }, production: { hold_until: 3800, production_at: 4000 },
    shipped: { hold_until: 3800, production_at: 4000, shipment: { carrier: "SynthPost", shipped_at: 9000 } },
    delivered: { hold_until: 3800, production_at: 4000, shipment: { carrier: "SynthPost", shipped_at: 9000 }, delivered_at: 99000, delivered_basis: "estimate" },
  };
  for (const status of matrix) for (const [stage, over] of Object.entries(stages)) for (const refund of [null, { state: "pending", at: 1 }, { state: "failed", at: 1 }]) {
    const tl = TL.buildTimeline({ ...base, status, paid_at: status === "awaiting_payment" ? null : 1100, ...over, refund });
    const at = `${status}/${stage}/${refund?.state}`;
    assert.equal(tl.filter((e) => e.state === "current").length, 1, at);
    assert.ok(tl.every((e) => e.label.trim()), at);
    if (stage === "delivered") assert.match(tl.find((e) => e.key === "delivered").label, /Estimated/, at);
  }
});

test("GET /v1/orders/:id artwork: words for every reader, the picture for the owner of a kept piece only; a status-link session gets city and country only", async () => {
  const t = await quiet(() => paidOrder());
  const read = async (cookie) => (await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie, origin: null }))).json.order;
  t.db.raw.prepare("UPDATE pieces SET preview_key = 'previews/x.png', style_id = 'geo' WHERE id = ?").run(t.proof.pieceId);
  const own = await read(t.cookie);
  assert.match(own.artwork.description, /^A grid of cut square tiles/);
  assert.equal(own.artwork.preview_url, `/v1/pieces/${t.proof.pieceId}/preview`);
  const token = new URL(await W.mintStatusLink(t.env, t.orderId)).hash.slice(3);
  const x = await t.call("POST", "/v1/orders/link/exchange", { body: { token } });
  const link = await read(x.setCookies.find((c) => c.startsWith("__Host-ga_o=")).split(";")[0]);
  assert.equal(link.artwork.description, own.artwork.description);
  assert.equal(link.artwork.preview_url, null);
  assert.ok(!JSON.stringify(link).includes(t.proof.pieceId));
  assert.deepEqual([link.destination.name, link.destination.postal_code], [null, null]);
  assert.ok(link.destination.city && link.destination.country);
  t.db.raw.prepare("UPDATE pieces SET status = 'deleting' WHERE id = ?").run(t.proof.pieceId);
  const gone = await read(t.cookie);
  assert.equal(gone.artwork.preview_url, null);
  assert.ok(gone.artwork.description.length > 10);
});

test("GET /v1/orders/:id: no supplier id, job id, token or sentinel in the read; javascript: and http: tracking addresses come back as text only", async () => {
  const t = await quiet(() => paidOrder());
  t.db.raw.prepare("UPDATE pieces SET engine_version = ? WHERE id = ?").run(DEVICE_LABEL, t.proof.pieceId);
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
  const tick = (at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at));
  await tick(hold + 1);
  const soid = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
  for (const [i, url] of ["javascript:alert(1)", "http://track.example.test/1"].entries()) {
    sup.advance(soid, "shipped", { id: `shp_${i}`, tracking_url: url });
    await tick(hold + 60 * (i + 1));
  }
  const r = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie, origin: null }));
  assert.ok(r.json.order.shipments.length >= 1);
  for (const s of r.json.order.shipments) { assert.equal(s.tracking_url, null); assert.ok(s.carrier && s.tracking_number); }
  for (const x of ["javascript:", "http://track", soid, t.jobId, t.snap.supplier_sku, "token", t.proof.proofId]) assert.ok(!r.text.includes(x), x);
  const cap = (content) => scan([{ kind: "http_out", name: "order read", content }], { includeReserved: true });
  assert.deepEqual(cap(r.text), []);
  assert.ok(cap(`${r.text}${DEVICE_LABEL}`).length > 0, "the scan can find it");
});

test("GET /v1/orders/:id after a reprint: the steps start again and follow the new print, not the first one's delivery", async () => {
  const t = await paidOrder();
  const at = ful(t).hold_until + 1;
  await quiet(() => W.tick(t.env, P(t), at));
  sup.advance(job(t).supplier_order_id, "delivered", { id: "shp_1", tracking_number: "FIRST-1" });
  await quiet(() => W.tick(t.env, P(t), at + 60));
  assert.equal(curKey(await read(t)), "delivered");
  const again = await quiet(() => W.createReprintJob(t.env, t.orderId, "ops-reprint-1", Math.floor(Date.now() / 1000) + 2)); // after the first print's events
  let o = await read(t);
  assert.equal(curKey(o), "paid");
  assert.deepEqual([o.shipments, o.delivery.delivered_at], [[], null]);
  const step = () => o.timeline.find((e) => e.key === "production");
  assert.deepEqual([step().state, step().detail], ["upcoming", "We are printing this one again for you."]);
  assert.equal(o.timeline.find((e) => e.key === "paid").until, null, "no second cancellation window");
  const p2 = { order_id: t.orderId, job_id: again.id };
  await quiet(() => W.tick(t.env, p2, at + 7200));
  assert.equal(curKey((o = await read(t))), "production");
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", again.id)[0].s, "shipped", { id: "shp_2", tracking_number: "SECOND-2" });
  await quiet(() => W.tick(t.env, p2, at + 7260));
  o = await read(t);
  assert.equal(curKey(o), "shipped");
  assert.deepEqual(o.shipments.map((s) => s.tracking_number), ["SECOND-2"]);
  assert.equal(step().detail, null);
});
