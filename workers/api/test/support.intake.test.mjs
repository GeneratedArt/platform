// REL-507 (#85): support intake backend. Photo cleaning, access, caps,
// idempotency, policy flag, general questions with Turnstile, the ops
// queue and resolution through the existing order actions, retention, and
// a leak check. Synthetic data, mock supplier, fake payments, R2 shim.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember, seedSession } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
let sup, pay, sent;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  sent = [];
  W.registerOrderMailer(async (m) => (sent.push(m), { ok: true }));
  W.mockAlerts.length = 0;
  W.mockDatapoints.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1", ...ACCESS_ENV };
const SENTINEL = "SENTINEL-GPS-7f3a";
const DESC = `The corner is bent ${SENTINEL}`;
let k = 0;
const key = () => `sup-${++k}-0123456789abcdef`;

// ── synthetic images ─────────────────────────────────────────────────────
const seg = (marker, payload) => {
  const p = Buffer.from(payload);
  return Buffer.concat([Buffer.from([0xff, marker, (p.length + 2) >> 8, (p.length + 2) & 0xff]), p]);
};
function jpegWithMetadata() {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
    seg(0xe1, `Exif\0\0GPS ${SENTINEL} lat 52.52 lon 13.40`),
    seg(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${SENTINEL}</x:xmpmeta>`),
    seg(0xed, `Photoshop 3.0\0IPTC ${SENTINEL}`),
    seg(0xfe, `comment ${SENTINEL}`),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.from([0x12, 0x34, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);
}
const chunk = (type, data) => {
  const d = Buffer.from(data);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(d.length);
  return Buffer.concat([len, Buffer.from(type, "latin1"), d, Buffer.alloc(4)]);
};
function pngWithMetadata() {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk("tEXt", `Comment\0${SENTINEL}`),
    chunk("iTXt", `XML:com.adobe.xmp\0\0\0\0\0${SENTINEL}`),
    chunk("eXIf", `MM\0*GPS ${SENTINEL}`),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
    chunk("IEND", ""),
  ]);
}

async function setup() {
  const t = await paidOrder({ env: ENV });
  t.upload = async (bytes, { cookie = t.cookie, order = t.orderId, contentType = "image/jpeg", length } = {}) => {
    const headers = new Headers({ Origin: "https://generatedart.com", "Content-Type": contentType, "X-Order-Ref": order });
    if (cookie) headers.set("Cookie", cookie);
    headers.set("Content-Length", String(length ?? bytes.length)); // a browser always sends one
    const res = await W.default.fetch(new Request("https://api.generatedart.com/v1/support/uploads", { method: "POST", headers, body: bytes, duplex: "half" }), t.env, t.call.ctx);
    await t.call.ctx.flush();
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  t.request = (body, { cookie = t.cookie } = {}) => t.call("POST", "/v1/support/requests", { cookie, body });
  return t;
}
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const objects = (t) => [...t.bucket.objects.entries()].filter(([k]) => k.startsWith("support/"));

test("photos: EXIF/XMP/IPTC/COM removed from JPEG, text/iTXt/eXIf removed from PNG; stored privately under support/, never in captures/", async () => {
  const t = await setup();
  for (const [bytes, type, ext] of [[jpegWithMetadata(), "image/jpeg", "jpg"], [pngWithMetadata(), "image/png", "png"]]) {
    const r = await quiet(() => t.upload(bytes, { contentType: type }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const row = t.db.q("SELECT * FROM support_photos WHERE id = ?", r.json.photo_id)[0];
    assert.equal(row.content_type, type);
    assert.match(row.r2_key, new RegExp(`^support/sph_[0-9a-f]{32}\\.${ext}$`));
    const stored = Buffer.from(t.bucket.objects.get(row.r2_key).bytes);
    assert.ok(!stored.includes(SENTINEL), `${type} still carries the sentinel`);
    assert.ok(stored.length < bytes.length);
    if (type === "image/jpeg") {
      for (const m of [0xe1, 0xed, 0xfe]) assert.ok(!stored.includes(Buffer.from([0xff, m])) || stored.indexOf(Buffer.from([0xff, 0xda])) < stored.indexOf(Buffer.from([0xff, m])), `marker ${m.toString(16)} survives`);
      assert.deepEqual([...stored.subarray(0, 2)], [0xff, 0xd8]);
      assert.deepEqual([...stored.subarray(-2)], [0xff, 0xd9]);
    } else {
      for (const c of ["tEXt", "iTXt", "eXIf"]) assert.ok(!stored.includes(Buffer.from(c)), `${c} survives`);
      assert.ok(stored.includes(Buffer.from("IDAT")) && stored.includes(Buffer.from("IEND")));
    }
  }
  assert.ok(![...t.bucket.objects.keys()].some((k) => k.startsWith("captures/")));
});

// A progressive JPEG has further segments between its scans, and a file may
// carry anything after its end marker. Neither may keep metadata.
test("photos: metadata between the scans of a progressive JPEG and after its end is removed; the scans are untouched", async () => {
  const t = await setup();
  const scan = (...data) => Buffer.concat([Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]), Buffer.from(data)]);
  const s1 = scan(0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56), s2 = scan(0x77, 0x88), dht = seg(0xc4, Buffer.alloc(20, 3));
  const head = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xdb, Buffer.alloc(65, 1)), seg(0xc2, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]))]);
  const eoi = Buffer.from([0xff, 0xd9]);
  const bytes = Buffer.concat([head, s1, seg(0xfe, `comment ${SENTINEL}`), seg(0xe1, `Exif\0\0${SENTINEL}`), dht, s2, eoi, Buffer.from(`trailer ${SENTINEL}`)]);
  const r = await quiet(() => t.upload(bytes));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const stored = Buffer.from(t.bucket.objects.get(t.db.q("SELECT r2_key k FROM support_photos WHERE id = ?", r.json.photo_id)[0].k).bytes);
  assert.deepEqual(stored, Buffer.concat([head, s1, dht, s2, eoi]));
});

test("photo upload from the page: the preflight allows X-Order-Ref on this route only", async () => {
  const t = await setup();
  const pre = async (path) => (await W.default.fetch(new Request(`https://api.generatedart.com${path}`, { method: "OPTIONS", headers: { Origin: "https://generatedart.com", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-order-ref" } }), t.env, t.call.ctx)).headers.get("access-control-allow-headers") ?? "";
  assert.match(await pre("/v1/support/uploads"), /x-order-ref/i);
  assert.match(await pre("/v1/support/uploads"), /content-type/i);
  assert.doesNotMatch(await pre("/v1/support/requests"), /x-order-ref/i);
});

test("photos: a 9 MB body through the route is 413; a second session cannot read the photo; nothing under /v1/captures/", async () => {
  const t = await setup();
  assert.equal((await quiet(() => t.upload(Buffer.alloc(9 * 1024 * 1024, 0xff)))).status, 413);
  assert.equal(objects(t).length, 0);
  const id = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  const key = objects(t)[0][0];
  t.env.CAPTURES = t.bucket; // even if the public capture route read the same bucket
  const other = seedSession(t.db, seedMember(t.db, "photo-stranger@example.test"));
  for (const p of [`/v1/support/photos/${id}`, `/v1/captures/${id}`, `/v1/captures/${key}`, `/v1/captures/${encodeURIComponent(key)}`]) {
    const r = await quiet(() => t.call("GET", p, { cookie: other.cookie, origin: null }));
    assert.ok([400, 401, 404].includes(r.status), `${p}: ${r.status}`);
    assert.ok(!(r.headers.get("content-type") ?? "").startsWith("image/"), p);
  }
});

test("upload refusals: 415 for HTML named .jpg, 413 from Content-Length and from the stream (read stops at the cap), 404 for another person's order, 401 without a session", async () => {
  const t = await setup();
  assert.equal((await quiet(() => t.upload(Buffer.from("<html><script>alert(1)</script></html>"), { contentType: "image/jpeg" }))).status, 415);
  assert.equal((await quiet(() => t.upload(Buffer.alloc(16), { length: 9 * 1024 * 1024 }))).status, 413);
  // Stream past the cap without a usable Content-Length.
  let pulled = 0;
  const chunkSize = 1024 * 1024;
  const stream = new ReadableStream({
    pull(ctrl) {
      if (pulled >= 9 * chunkSize) return ctrl.close();
      pulled += chunkSize;
      ctrl.enqueue(new Uint8Array(chunkSize).fill(0xff));
    },
  });
  const r = await W.readCapped(stream).catch((e) => e);
  assert.equal(r.code, "too_large");
  assert.ok(r.read <= W.MAX_PHOTO_BYTES + chunkSize, `read ${r.read}`);
  assert.ok(pulled <= W.MAX_PHOTO_BYTES + 2 * chunkSize);
  // Another member's order: one 404 body, same as an unknown order.
  const other = await paidOrder({ env: ENV });
  const a = await quiet(() => t.upload(jpegWithMetadata(), { order: other.orderId }));
  const b = await quiet(() => t.upload(jpegWithMetadata(), { order: "ord_" + "0".repeat(32) }));
  assert.equal(a.status, 404);
  assert.deepEqual(a.json.error, b.json.error);
  assert.equal((await quiet(() => t.upload(jpegWithMetadata(), { cookie: null }))).status, 401);
  assert.equal(objects(t).length, 0);
});

test("request with photos: 201 with ref, policy and next steps; issue row in the ops queue with the photo count; replay gives one row and one mail", async () => {
  const t = await setup();
  const ids = [];
  for (let i = 0; i < 2; i++) ids.push((await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id);
  const body = { category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: ids, idempotency_key: key() };
  const r = await quiet(() => t.request(body));
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.request_ref, /^SR-[0-9A-Z]{10}$/);
  assert.equal(r.json.policy, "not_applicable", "no window configured: no promise");
  assert.ok(r.json.next_steps.includes("we_review"));
  assert.equal(r.json.reply_within_days, null);
  const again = await quiet(() => t.request(body));
  assert.deepEqual(again.json, r.json);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, 1);
  assert.equal(sent.filter((m) => m.template === "support_received").length, 1);
  const m = sent.find((x) => x.template === "support_received");
  assert.deepEqual(Object.keys(m.params).sort(), ["reply_within_days", "request_ref", "support_url"]);
  assert.ok(!JSON.stringify(m).includes(SENTINEL), "the mail does not repeat the description");
  const [req] = t.db.q("SELECT * FROM support_requests");
  const [iss] = t.db.q("SELECT * FROM order_issues WHERE id = ?", req.order_issue_id);
  assert.equal(iss.type, "damage");
  assert.equal(iss.state, "open");
  assert.ok(!iss.description.includes(SENTINEL));
  assert.deepEqual(t.db.q("SELECT seq FROM support_photos WHERE request_id = ? ORDER BY seq", req.id).map((x) => x.seq), [1, 2]);
  const own = await quiet(() => t.call("GET", `/v1/support/requests/${r.json.request_ref}`, { cookie: t.cookie, origin: null }));
  assert.equal(own.status, 200);
  assert.equal(own.json.photo_count, 2);
  assert.equal(own.json.state, "received");
  assert.ok(!own.text.includes(SENTINEL));
  assert.match(own.headers.get("cache-control"), /private, no-store/);
});

test("request refusals: a fifth photo is 400; another session's photo is 409 photo_not_yours; a second session gets 404 on the request", async () => {
  const t = await setup();
  const five = Array.from({ length: 5 }, (_, i) => `sph_${String(i).padStart(32, "0")}`);
  assert.equal((await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: five, idempotency_key: key() }))).status, 400);
  // A second session of the same account uploads; the first session may not use it.
  const s2 = seedSession(t.db, t.account);
  const theirs = (await quiet(() => t.upload(jpegWithMetadata(), { cookie: s2.cookie }))).json.photo_id;
  const r = await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [theirs], idempotency_key: key() }));
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "photo_not_yours");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, 0);
  const ok = await quiet(() => t.request({ category: "not_arrived", order_ref: t.orderId, description: DESC, idempotency_key: key() }));
  const stranger = seedMember(t.db, "stranger@example.test");
  const s3 = seedSession(t.db, stranger);
  const g = await quiet(() => t.call("GET", `/v1/support/requests/${ok.json.request_ref}`, { cookie: s3.cookie, origin: null }));
  assert.equal(g.status, 404);
  const none = await quiet(() => t.call("GET", `/v1/support/requests/SR-0000000000`, { cookie: s3.cookie, origin: null }));
  assert.deepEqual(g.json.error, none.json.error);
});

test("policy flag with an injected delivery date: 40 days after delivery with a 14-day window is outside_window; nothing automatic", async () => {
  const t = await setup();
  t.env.SUPPORT_CLAIM_WINDOW_DAYS = "14";
  t.env.SUPPORT_REPLY_DAYS = "2";
  const now = Math.floor(Date.now() / 1000);
  t.db.raw.prepare("UPDATE job_fulfilment SET delivered_at = ?, delivered_basis = 'carrier' WHERE job_id = ?").run(now - 40 * 86400, t.jobId);
  const refundsBefore = t.db.q("SELECT COUNT(*) n FROM refunds")[0].n;
  const jobsBefore = t.db.q("SELECT COUNT(*) n FROM production_jobs")[0].n;
  const late = await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, idempotency_key: key() }));
  assert.equal(late.json.policy, "outside_window");
  assert.ok(late.json.next_steps.includes("outside_window_policy_applies"));
  assert.equal(late.json.reply_within_days, 2);
  t.db.raw.prepare("UPDATE job_fulfilment SET delivered_at = ? WHERE job_id = ?").run(now - 3 * 86400, t.jobId);
  const early = await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, idempotency_key: key() }));
  assert.equal(early.json.policy, "within_window");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds")[0].n, refundsBefore);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM production_jobs")[0].n, jobsBefore);
});

test("general question: Turnstile required; stored with no order; same response whether or not the email has an account; sentinel in no log, alert or analytics", async () => {
  const t = await setup();
  const ask = (email, token = "mock-pass:support_request") => t.call("POST", "/v1/support/requests", { body: { category: "order_question", description: DESC, contact_email: email, idempotency_key: key(), turnstile_token: token } });
  const { result, lines } = await captureLogs(async () => {
    const bad = await ask("someone@example.test", "wrong");
    const known = await ask(t.email);
    const unknown = await ask("nobody-here@example.test");
    return { bad, known, unknown };
  });
  assert.equal(result.bad.status, 403);
  assert.equal(result.bad.json.error, "turnstile_failed");
  assert.equal(result.known.status, 201);
  const strip = (j) => ({ ...j, request_ref: "x" });
  assert.deepEqual(strip(result.known.json), strip(result.unknown.json));
  const rows = t.db.q("SELECT order_id, contact_email FROM support_requests ORDER BY created_at");
  assert.ok(rows.every((r) => r.order_id === null && r.contact_email));
  const all = JSON.stringify({ lines, alerts: W.mockAlerts, analytics: W.mockDatapoints });
  assert.ok(!all.includes(SENTINEL), "description leaked");
  assert.ok(!all.includes("nobody-here@example.test") && !all.includes(t.email), "email leaked");
  // The shared helper fails closed when the mock is on in production:
  // 503 turnstile_unconfigured and no row, as for the consumer callers.
  const before = t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n;
  t.env.ENVIRONMENT = "production";
  const prod = await quiet(() => ask("someone@example.test"));
  assert.equal(prod.status, 503);
  assert.equal(prod.json.error, "turnstile_unconfigured");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, before);
});

test("ops: support sees the queue, detail and photos, cannot resolve; admin resolves by reprint only after the reprint action; refund likewise; one job seq 2 and one refund row", async () => {
  const t = await setup();
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "support test operator" }));
  }
  const A = () => asOperator("admin@example.test");
  const S = () => asOperator("support@example.test");
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h + 1));
  sup.advance(t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s, "delivered");
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, Math.floor(Date.now() / 1000) + 99999));
  const pid = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  const r1 = (await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [pid], idempotency_key: key() }))).json.request_ref;
  const r2 = (await quiet(() => t.request({ category: "quality", order_ref: t.orderId, description: DESC, idempotency_key: key() }))).json.request_ref;

  const q = await quiet(() => t.call("GET", "/v1/admin/support", { headers: S(), origin: null }));
  assert.equal(q.status, 200);
  assert.deepEqual(q.json.items.map((i) => i.ref).sort(), [r1, r2].sort());
  const d = await quiet(() => t.call("GET", `/v1/admin/support/${r1}`, { headers: S(), origin: null }));
  assert.equal(d.json.request.description, DESC);
  assert.equal(d.json.photos.length, 1);
  const photo = await quiet(() => t.call("GET", `/v1/admin/support/${r1}/photos/1`, { headers: S(), origin: null }));
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("cache-control"), "private, no-store");
  assert.equal(photo.headers.get("content-type"), "image/jpeg");
  const state = (h, ref, body) => quiet(() => t.call("POST", `/v1/admin/support/${ref}/state`, { headers: h, body: { reason: "support request handling", idempotency_key: key(), ...body } }));
  assert.equal((await state(S(), r1, { state: "in_review" })).status, 200);
  assert.equal((await state(S(), r1, { state: "resolved", resolution: "reprint" })).status, 403);
  const early = await state(A(), r1, { state: "resolved", resolution: "reprint" });
  assert.equal(early.status, 409);
  assert.equal(early.json.error, "resolution_not_applied");
  // The reprint itself goes through the audited order action (#76).
  const rp = await quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: A(), body: { action: "reprint", reason: "damaged on arrival, photos seen", idempotency_key: key() } }));
  assert.equal(rp.status, 200, rp.text);
  assert.equal((await state(A(), r1, { state: "resolved", resolution: "reprint" })).status, 200);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM production_jobs WHERE order_id = ? AND seq = 2", t.orderId)[0].n, 1);
  const rf = await quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: A(), body: { action: "refund", reason: "quality below standard, partial", idempotency_key: key(), params: { amount_minor: 100 } } }));
  assert.equal(rf.status, 200, rf.text);
  assert.equal((await state(A(), r2, { state: "resolved", resolution: "refund" })).status, 200);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId)[0].n, 1);
  const rows = t.db.q("SELECT ref, state, resolution FROM support_requests ORDER BY created_at");
  assert.deepEqual(rows.map((r) => [r.state, r.resolution]), [["resolved", "reprint"], ["resolved", "refund"]]);
  assert.equal(t.db.q("SELECT state FROM order_issues WHERE id = (SELECT order_issue_id FROM support_requests WHERE ref = ?)", r2)[0].state, "closed");
  const own = await quiet(() => t.call("GET", `/v1/support/requests/${r1}`, { cookie: t.cookie, origin: null }));
  assert.equal(own.json.resolution, "reprint");
  assert.ok(t.db.q("SELECT COUNT(*) n FROM audit_log WHERE target_kind = 'support_request'")[0].n >= 3);
});

test("retention: an unattached upload is purged after 24 h; photos of a resolved request after the retention days; R2 object and row both", async () => {
  const t = await setup();
  t.env.SUPPORT_PHOTO_RETENTION_DAYS = "30";
  const loose = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  const kept = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  const ref = (await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [kept], idempotency_key: key() }))).json.request_ref;
  const now = Math.floor(Date.now() / 1000);
  let r = await quiet(() => W.purgeSupportPhotos(t.env, now + 3600));
  assert.deepEqual(r, { unattached: 0, retained: 0 });
  r = await quiet(() => W.purgeSupportPhotos(t.env, now + 86400 + 60));
  assert.deepEqual(r, { unattached: 1, retained: 0 });
  assert.ok(t.db.q("SELECT deleted_at FROM support_photos WHERE id = ?", loose)[0].deleted_at);
  const ledger = () => t.db.q("SELECT subject_id s FROM deletion_ledger WHERE subject_kind = 'support_photo' ORDER BY deleted_at").map((r) => r.s);
  assert.deepEqual(ledger(), [loose], "the purge leaves a ledger row");
  assert.equal(objects(t).length, 1);
  t.db.raw.prepare("UPDATE support_requests SET state = 'resolved', resolution = 'none', resolved_at = ?, photos_delete_after = ? WHERE ref = ?").run(now, now + 30 * 86400, ref);
  r = await quiet(() => W.purgeSupportPhotos(t.env, now + 29 * 86400));
  assert.equal(r.retained, 0);
  r = await quiet(() => W.purgeSupportPhotos(t.env, now + 30 * 86400 + 1));
  assert.equal(r.retained, 1);
  assert.equal(objects(t).length, 0);
  assert.deepEqual(ledger(), [loose, kept]);
  assert.ok([...t.bucket.objects.keys()].some((k) => k.startsWith("ops/deletion-ledger/") && k.endsWith(`/support_photo-${kept}.json`)), "and its copy outside the database");
});

test("account deletion: the account's requests and photos go with it, another reader's stay; the ops issue closes", async () => {
  const t = await setup();
  const accountId = t.db.q("SELECT account_id a FROM orders WHERE id = ?", t.orderId)[0].a;
  const pid = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  const ref = (await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [pid], idempotency_key: key() }))).json.request_ref;
  const other = (await quiet(() => t.request({ category: "other", contact_email: "someone@example.test", description: "a question", turnstile_token: "mock-pass", idempotency_key: key() }))).json.request_ref;
  t.db.raw.prepare("UPDATE support_requests SET account_id = NULL WHERE ref = ?").run(other);
  const P = W.supportDeletionParticipant, now = Math.floor(Date.now() / 1000);
  assert.equal(await P.blocksGuestPurge(t.env, accountId), true, "a guest with an open request is not purged");

  const r = await quiet(() => P.immediate(t.env, { accountId, requestId: "dr1", now }));
  assert.deepEqual(r.deleted, [{ kind: "support_photo", id: pid }]);
  assert.deepEqual(t.db.q("SELECT ref FROM support_requests").map((x) => x.ref), [other]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_photos")[0].n, 0);
  assert.equal(objects(t).length, 0);
  assert.deepEqual({ ...t.db.q("SELECT state, closed_reason FROM order_issues WHERE description LIKE '%' || ?", ref)[0] }, { state: "closed", closed_reason: "account_deleted" });
  assert.equal(await P.blocksGuestPurge(t.env, accountId), false);
  assert.deepEqual((await quiet(() => P.immediate(t.env, { accountId, requestId: "dr1", now }))).deleted, [], "a rerun finds nothing");
});

test("account deletion with an open dispute: the request stays until the dispute closes, then the daily purge removes it", async () => {
  const t = await setup();
  const accountId = t.db.q("SELECT account_id a FROM orders WHERE id = ?", t.orderId)[0].a;
  const pid = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [pid], idempotency_key: key() }));
  const now = Math.floor(Date.now() / 1000);
  t.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, opened_at, updated_at) VALUES ('dp_1', ?, 'pi_x', 100, 'chf', 'needs_response', ?, ?)").run(t.orderId, now, now);
  const left = () => [t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, objects(t).length];
  // A live account is never touched by the daily purge.
  await quiet(() => W.purgeSupportPhotos(t.env, now));
  assert.deepEqual(left(), [1, 1]);
  t.db.raw.prepare("INSERT INTO deletion_requests (id, account_ref, requested_at, state, step) VALUES ('dr1', ?, ?, 'deferred', 7)").run(accountId, now);
  assert.deepEqual((await quiet(() => W.supportDeletionParticipant.immediate(t.env, { accountId, requestId: "dr1", now }))).deleted, []);
  await quiet(() => W.purgeSupportPhotos(t.env, now));
  assert.deepEqual(left(), [1, 1], "the dispute is open");
  t.db.raw.prepare("UPDATE disputes SET outcome = 'won', closed_at = ? WHERE id = 'dp_1'").run(now);
  await quiet(() => W.purgeSupportPhotos(t.env, now));
  assert.deepEqual(left(), [0, 0]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'support_photo' AND subject_id = ?", pid)[0].n, 1);
});

test("disabled: every support route is 404", async () => {
  const t = await setup();
  t.env.SUPPORT_INTAKE_ENABLED = undefined;
  assert.equal((await quiet(() => t.upload(jpegWithMetadata()))).status, 404);
  assert.equal((await quiet(() => t.request({ category: "other", order_ref: t.orderId, description: DESC, idempotency_key: key() }))).status, 404);
  assert.equal((await quiet(() => t.call("GET", "/v1/support/requests/SR-0000000000", { cookie: t.cookie, origin: null }))).status, 404);
});

test("support_received template: closed params, no description, escaped, registry-safe param names", () => {
  const FORBIDDEN = [/recipe/i, /point/i, /sample/i, /signal/i, /window/i, /start/i, /end_?at/i, /device/i, /provider/i, /style/i, /preview/i, /kept/i, /piece/i, /image/i, /png/i, /hr$|heart/i, /sleep/i, /workout/i, /value/i, /unit/i];
  const d = W.supportReceived;
  for (const k of d.paramKeys) for (const re of FORBIDDEN) assert.ok(!re.test(k), k);
  const r = d.render(d.validate({ request_ref: "SR-ABCDEFGH12", reply_within_days: 2, support_url: "https://generatedart.com/support/" }));
  assert.match(r.text, /SR-ABCDEFGH12/);
  assert.match(r.text, /within 2 working days/);
  assert.throws(() => d.validate({ request_ref: "SR-ABCDEFGH12", reply_within_days: null, support_url: "https://generatedart.com/support/", description: "x" }));
  assert.throws(() => d.validate({ request_ref: "<b>", reply_within_days: null, support_url: "https://generatedart.com/support/" }));
});

test("one key, another report: 409, so no report is lost behind an earlier one's reference", async () => {
  const t = await setup();
  const body = { category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [], idempotency_key: key() };
  const first = await quiet(() => t.request(body));
  assert.equal(first.status, 201, first.text);
  const other = await quiet(() => t.request({ ...body, description: "A different problem (synthetic)" }));
  assert.deepEqual([other.status, other.json.error], [409, "idempotency_mismatch"]);
  assert.equal((await quiet(() => t.request(body))).json.request_ref, first.json.request_ref);
  assert.equal((await quiet(() => t.request({ ...body, description: "A different problem (synthetic)", idempotency_key: key() }))).status, 201);
});

test("retention: a request resolved before the owner set the number of days is purged once it is set", async () => {
  const t = await setup();
  const id = (await quiet(() => t.upload(jpegWithMetadata()))).json.photo_id;
  await quiet(() => t.request({ category: "damaged", order_ref: t.orderId, description: DESC, photo_ids: [id], idempotency_key: key() }));
  const now = Math.floor(Date.now() / 1000);
  t.db.raw.prepare("UPDATE support_requests SET state = 'resolved', resolution = 'none', resolved_at = ?").run(now);
  const purge = (days) => quiet(() => W.purgeSupportPhotos(t.env, now + days * 86400 + 1)).then((r) => r.retained);
  t.env.SUPPORT_PHOTO_RETENTION_DAYS = undefined;
  assert.equal(await purge(400), 0);
  t.env.SUPPORT_PHOTO_RETENTION_DAYS = "30";
  assert.equal(await purge(29), 0);
  assert.equal(await purge(30), 1);
  assert.equal(objects(t).length, 0);
});

test("the footer of every page and /contact/ point to /support/", () => {
  const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  assert.match(read("_data/ga_nav.yml").split("\nfooter:")[1], /label: Support, url: \/support\/ /);
  assert.match(read("contact/index.html"), /href="\/support\/"/);
});

test("photo upload through the request guards: over 1 MB, with a maker signed in too; a form type or a foreign origin is refused, and no other route takes an image", async () => {
  const t = await setup();
  const jpeg = jpegWithMetadata();
  const pad = Buffer.alloc(65000, 1);
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, (pad.length + 2) >> 8, (pad.length + 2) & 255]), pad]);
  const big = Buffer.concat([jpeg.subarray(0, 2), ...Array(20).fill(com), jpeg.subarray(2)]);
  assert.ok(big.length > 1024 * 1024);
  assert.equal((await quiet(() => t.upload(big))).status, 201);
  assert.equal((await quiet(() => t.upload(jpeg, { cookie: `${t.cookie}; ga_session=maker-synthetic` }))).status, 201);
  for (const contentType of ["text/plain", "multipart/form-data; boundary=x", "application/x-www-form-urlencoded"]) assert.equal((await quiet(() => t.upload(jpeg, { contentType }))).status, 415, contentType);
  const post = (path, headers) => quiet(() => W.default.fetch(new Request(`https://api.generatedart.com${path}`, { method: "POST", headers: { Cookie: t.cookie, "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length), Origin: "https://generatedart.com", ...headers }, body: jpeg }), t.env, t.call.ctx));
  assert.equal((await post("/v1/support/uploads", { Origin: "https://evil.example.test", "X-Order-Ref": t.orderId })).status, 403);
  assert.equal((await post("/v1/support/requests", {})).status, 415);
});
