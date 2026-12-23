// REL-508 (#86): certificate registry and privacy-safe lookup. Mock
// supplier drives a synthetic order to shipped; fake payments refund it.
// Synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember, seedSession } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES, seedOrder, signWebhook } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { providerEvent } from "./fixtures/payments/events.mjs";
import { RESERVED, WINDOW_START, sentinelRecipe, sentinelSeries } from "./leak/sentinels.mjs";
import { scan } from "./leak/scan.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
let sup, pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockDatapoints.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", CERTIFICATES_ENABLED: "1", ...ACCESS_ENV };
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const certs = (t) => t.db.q("SELECT * FROM certificates WHERE order_id = ?", t.orderId);
let ip = 0;
const lookup = (t, id, from = `198.51.100.${++ip % 250}`) => t.call("POST", "/v1/certificates/lookup", { body: { id }, ip: from });

async function shipped(env = ENV, ship = ADDRESSES.DE) {
  const t = await paidOrder({ env, ship });
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1));
  t.soid = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
  sup.advance(t.soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 60));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "shipped");
  t.hold = hold;
  return t;
}

test("one certificate at the first shipment; repeated callbacks, delivery and a reprint keep one; not before shipment; none when disabled", async () => {
  const pre = await paidOrder({ env: ENV });
  assert.equal(certs(pre).length, 0);
  const t = await shipped();
  assert.equal(certs(t).length, 1);
  const [c] = certs(t);
  assert.ok(W.validCertificateId(c.id), c.id);
  assert.equal(c.status, "valid");
  assert.equal(c.public_title, null);
  assert.match(c.order_month, /^\d{4}-\d{2}$/);
  for (let i = 0; i < 3; i++) await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.hold + 100 + i));
  await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "shipped", { kind: "supplier" }, {}));
  sup.advance(t.soid, "delivered");
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.hold + 200));
  assert.equal(certs(t).length, 1);
  assert.equal(certs(t)[0].id, c.id);
  const off = await shipped({ ...ENV, CERTIFICATES_ENABLED: undefined });
  assert.equal(certs(off).length, 0);
});

test("ids: random bytes only; a stubbed source gives a fixed id; two orders from one recipe differ; check character rejects a typo", async () => {
  const fixed = (n) => new Uint8Array(n).fill(7);
  assert.equal(W.newCertificateId(fixed), W.newCertificateId(fixed));
  const a = W.newCertificateId();
  const b = W.newCertificateId();
  assert.notEqual(a, b);
  assert.ok(W.validCertificateId(a));
  const typo = a.slice(0, 10) + (a[10] === "0" ? "1" : "0") + a.slice(11);
  assert.equal(W.validCertificateId(typo), false);
  // Exhaustive over 200 random ids (#86 "check character rejects a typo"):
  // every substitution of every one of the 17 characters (check character
  // included) and every swap of two adjacent different characters is
  // rejected. The old (s*32 + v) % 31 accepted 0<->Z and every swap.
  const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let subs = 0;
  let swaps = 0;
  for (let n = 0; n < 200; n++) {
    const id = W.newCertificateId();
    assert.ok(W.validCertificateId(id), id);
    for (let i = 5; i < 22; i++) {
      for (const ch of CROCK) {
        if (ch === id[i]) continue;
        subs++;
        assert.equal(W.validCertificateId(id.slice(0, i) + ch + id.slice(i + 1)), false, `substitution at ${i}`);
      }
      if (i < 21 && id[i] !== id[i + 1]) {
        swaps++;
        assert.equal(W.validCertificateId(id.slice(0, i) + id[i + 1] + id[i] + id.slice(i + 2)), false, `swap at ${i}`);
      }
    }
  }
  assert.equal(subs, 200 * 17 * 31);
  assert.ok(swaps > 200 * 15);
  // Same proof and recipe twice (paidOrder seeds the same synthetic recipe).
  const t1 = await shipped();
  const t2 = await shipped();
  assert.notEqual(certs(t1)[0].id, certs(t2)[0].id);
});

// #259 backward compatibility. The check character changed from version 1
// ((s*32 + v) % 31, frozen below exactly as it shipped before #259) to
// version 2 (GF(32)). An id persisted and printed under version 1 must keep
// resolving; new ids are issued and typo-checked under version 2 only.
const CROCK_V1 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function legacyV1Id(bytes) {
  const body = [...bytes].map((x) => CROCK_V1[x & 31]).join("");
  let s = 0;
  for (const ch of body) s = (s * 32 + CROCK_V1.indexOf(ch)) % 31;
  return `GA-C-${body}${CROCK_V1[s]}`;
}

test("#259 back-compat: version 1 ids already persisted still resolve (valid and revoked); new ids are version 2; versions dispatch explicitly", async () => {
  // Deterministic synthetic version 1 ids whose check differs from version 2.
  const legacy = [];
  for (let seed = 1; legacy.length < 64; seed++) {
    const b = new Uint8Array(16).map((_, i) => (seed * 131 + i * 17 + ((seed * i) % 29)) & 255);
    const id = legacyV1Id(b);
    if (W.certificateIdVersion(id) === 1) legacy.push(id);
  }
  for (const id of legacy) {
    assert.equal(W.validCertificateId(id), false, "a version 1 id is not a valid new id");
    assert.equal(W.lookupCertificateId(id), true, "but it is still worth a lookup");
  }
  // Every newly issued id is version 2.
  for (let n = 0; n < 500; n++) assert.equal(W.certificateIdVersion(W.newCertificateId()), 2);
  // Persist two legacy ids as issued records (one valid, one revoked) and look them up.
  const t = await shipped();
  t.db.raw.prepare("UPDATE certificates SET id = ? WHERE order_id = ?").run(legacy[0], t.orderId);
  const ok = await quiet(() => lookup(t, legacy[0]));
  assert.equal(ok.status, 200);
  assert.equal(ok.json.status, "valid");
  assert.equal(ok.json.certificate_id, legacy[0]);
  const t2 = await shipped();
  t2.db.raw.prepare("UPDATE certificates SET id = ?, status = 'revoked', revoked_at = 1, revoked_reason = 'operator' WHERE order_id = ?").run(legacy[1], t2.orderId);
  const rv = await quiet(() => lookup(t2, legacy[1]));
  assert.deepEqual(rv.json, { status: "revoked", certificate_id: legacy[1] });
  // A typo of a persisted legacy id that is not itself a stored id: same 404 as unknown.
  const body = (r) => JSON.stringify({ ...r.json, request_id: undefined });
  const unknown = await quiet(() => lookup(t, W.newCertificateId()));
  const swapped = legacy[2].slice(0, 9) + legacy[2][10] + legacy[2][9] + legacy[2].slice(11);
  const r = await quiet(() => lookup(t, swapped));
  assert.equal(r.status, 404);
  assert.equal(body(r), body(unknown));
  // A typo of a new id that happens to satisfy version 1 reaches the database
  // and misses: same 404, never another record.
  let probed = 0;
  for (let n = 0; n < 400 && probed < 5; n++) {
    const id = W.newCertificateId();
    for (let i = 5; i < 21 && probed < 5; i++) {
      const sw = id.slice(0, i) + id[i + 1] + id[i] + id.slice(i + 2);
      if (id[i] === id[i + 1] || W.certificateIdVersion(sw) !== 1) continue;
      assert.equal(W.validCertificateId(sw), false);
      const m = await quiet(() => lookup(t, sw));
      assert.equal(m.status, 404);
      assert.equal(body(m), body(unknown));
      probed++;
    }
  }
  assert.equal(probed, 5);
});

test("#259 boundaries: an id whose version 1 and 2 checks agree is version 2 and resolves; a check matching neither is 0 and 404s; final-position swaps and check substitutions fail; null clears the title", async () => {
  const CROCK = CROCK_V1;
  // Overlap: synthetic bodies whose two checks coincide dispatch to version 2,
  // are valid new ids and resolve when persisted.
  const both = [];
  const neither = [];
  for (let seed = 1; (both.length < 8 || neither.length < 8) && seed < 20000; seed++) {
    const b = new Uint8Array(16).map((_, i) => (seed * 197 + i * 23 + ((seed * (i + 3)) % 31)) & 255);
    const v1 = legacyV1Id(b);
    if (W.certificateIdVersion(v1) === 2 && both.length < 8) both.push(v1);
    if (W.certificateIdVersion(v1) === 1 && neither.length < 8) {
      const bad = [...CROCK].map((ch) => v1.slice(0, 21) + ch).find((x) => W.certificateIdVersion(x) === 0);
      if (bad) neither.push(bad);
    }
  }
  assert.equal(both.length, 8);
  assert.equal(neither.length, 8);
  for (const id of both) assert.ok(W.validCertificateId(id) && W.lookupCertificateId(id));
  for (const id of neither) assert.equal(W.lookupCertificateId(id), false);
  const t = await shipped();
  t.db.raw.prepare("UPDATE certificates SET id = ? WHERE order_id = ?").run(both[0], t.orderId);
  const ok = await quiet(() => lookup(t, both[0]));
  assert.equal(ok.status, 200);
  assert.equal(ok.json.certificate_id, both[0]);
  const body = (r) => JSON.stringify({ ...r.json, request_id: undefined });
  const malformed = await quiet(() => lookup(t, "not-an-id"));
  const miss = await quiet(() => lookup(t, neither[0]));
  assert.equal(miss.status, 404);
  assert.equal(body(miss), body(malformed));
  // The last body character next to the check character, and the check
  // character itself, for 300 new ids.
  for (let n = 0; n < 300; n++) {
    const id = W.newCertificateId();
    if (id[20] !== id[21]) assert.equal(W.validCertificateId(id.slice(0, 20) + id[21] + id[20]), false, `final swap ${id}`);
    for (const ch of CROCK) if (ch !== id[21]) assert.equal(W.validCertificateId(id.slice(0, 21) + ch), false, `check substitution ${id}`);
  }
  // The owner clears a title with null; lookup then shows none.
  const own = certs(t)[0].id;
  const patch = (body) => quiet(() => t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie: t.cookie, body }));
  assert.equal((await patch({ public_title: "Evening 3" })).status, 200);
  assert.equal((await quiet(() => lookup(t, own))).json.title, "Evening 3");
  const cleared = await patch({ public_title: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.public_title, null);
  assert.equal(certs(t)[0].public_title, null);
  assert.equal((await quiet(() => lookup(t, own))).json.title, null);
});

test("lookup leak test: exactly the allowed keys; no sentinel, order number, piece, email, name, country, sha or kept number", async () => {
  const SENT = "SENTINEL-7Q2";
  const t = await shipped(ENV, { ...ADDRESSES.DE, name: `Käuferin ${SENT}` });
  const { result: r, lines } = await captureLogs(() => lookup(t, certs(t)[0].id));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ["certificate_id", "edition", "order_month", "product", "status", "title"]);
  assert.deepEqual(Object.keys(r.json.product).sort(), ["name", "paper", "size_label"]);
  assert.equal(r.json.edition, "1 of 1");
  assert.equal(r.json.title, null);
  const o = t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
  const s = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  const ship = JSON.parse(s.ship_to_json);
  for (const leak of [SENT, o.public_number, o.id, o.account_id, s.piece_id, s.contact_email, ship.name, ship.postal_code, s.master_sha256, s.proof_id].filter(Boolean)) {
    assert.ok(!r.text.includes(String(leak)), `lookup leaks ${leak}`);
  }
  // A two-letter country code can occur inside the random certificate id
  // (Crockford base 32 includes D and E), so check it as a JSON value.
  const values = JSON.stringify(r.json, (k, v) => (k === "certificate_id" ? undefined : v));
  assert.ok(!values.includes(ship.country), `lookup leaks ${ship.country}`);
  assert.ok(!r.text.includes(`"${ship.country}"`), `lookup leaks ${ship.country}`);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(!lines.join("\n").includes(certs(t)[0].id), "the certificate id reached a log line");
  assert.ok(!JSON.stringify(W.mockDatapoints).includes(certs(t)[0].id));
});

test("lookup leak test, planted: with sample value, window, device, recipe, kept and preview number behind the order, none is in the lookup; nor the piece id", async () => {
  const PREVIEW = "GA-SENTINEL-PREVIEW-0001";
  const t = await shipped();
  const { piece_id: piece } = t.db.q("SELECT piece_id FROM orders WHERE id = ?", t.orderId)[0];
  assert.equal(piece, t.proof.pieceId, "the order row names the piece");
  const run = (sql, ...a) => assert.equal(Number(t.db.raw.prepare(sql).run(...a).changes), 1, sql);
  const inputs = JSON.stringify({ series: sentinelSeries(), recipe: sentinelRecipe(), window_date: new Date(WINDOW_START * 1000).toISOString().slice(0, 10), preview_number: PREVIEW });
  run("UPDATE piece_inputs SET kept_number = ? WHERE piece_id = ?", RESERVED.kept_number, piece);
  run("INSERT INTO drafts (account_id, draft_id, entry_path, style_id, step, created_at, updated_at, expires_at) VALUES (?, ?, 'import', ?, 3, ?, ?, ?)", t.account, PREVIEW, inputs, WINDOW_START, WINDOW_START, 9_999_999_999);
  // The snapshot is what a certificate is copied from; lift its guards to plant.
  t.db.raw.exec("DROP TRIGGER order_snapshots_immutable; DROP TRIGGER order_snapshots_sealed;");
  run("UPDATE order_snapshots SET crop_json = ? WHERE order_id = ?", inputs, t.orderId);
  await t.bucket.put(`recipes/${piece}.bin`, inputs);
  const hits = (text) => {
    const h = scan([{ name: "lookup", kind: "http_out", content: text }]).map((f) => f.sentinel);
    for (const [k, v] of [["kept_number", RESERVED.kept_number], ["preview_number", PREVIEW], ["piece_id", piece]]) if (text.includes(v)) h.push(k);
    return [...new Set(h)].sort();
  };
  const stored = JSON.stringify(["piece_inputs", "drafts", "order_snapshots"].map((n) => t.db.q(`SELECT * FROM ${n}`)));
  assert.deepEqual(hits(stored), ["device_label", "kept_number", "piece_id", "preview_number", "provider_label", "recipe_fragment", "sample_value", "window_start"], "planted, and the search finds each");
  // Issue the certificate again from the planted rows, through the real statement.
  t.db.raw.prepare("DELETE FROM certificates").run();
  t.db.raw.exec("DROP TRIGGER orders_status_guard");
  run("UPDATE orders SET status = 'in_production' WHERE id = ?", t.orderId);
  assert.equal(await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "shipped", { kind: "supplier" }, {})), "moved");
  const r = await quiet(() => lookup(t, certs(t)[0].id));
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "valid");
  assert.deepEqual(hits(r.text), []);
  assert.deepEqual(hits(JSON.stringify(certs(t))), [], "nor in the registry row");
});

test("lookup: the raw 404 bodies of an unknown and a malformed id are identical but for the request_id", async () => {
  const t = await shipped();
  const unknown = await quiet(() => lookup(t, W.newCertificateId()));
  assert.equal(unknown.status, 404);
  // The app puts a fresh request_id in every 404 body; only its value is
  // masked, every other byte is compared.
  const raw = (r) => r.text.replace(/"request_id":"[0-9a-f-]{36}"/, '"request_id":"-"');
  assert.equal(raw(unknown), '{"error":"not_found","request_id":"-"}');
  for (const bad of ["not-an-id", "", certs(t)[0].id.toLowerCase(), 42, null]) {
    const r = await quiet(() => lookup(t, bad));
    assert.equal(r.status, 404, JSON.stringify(bad));
    assert.equal(raw(r), raw(unknown));
    assert.equal(r.text.length, unknown.text.length);
    for (const h of ["content-type", "content-length", "cache-control"]) assert.equal(r.headers.get(h), unknown.headers.get(h), h);
  }
});

test("lookup: unknown and malformed ids give the same 404 body; disabled gives it too; example ids are labelled; GET status", async () => {
  const t = await shipped();
  const unknown = await quiet(() => lookup(t, W.newCertificateId()));
  const malformed = await quiet(() => lookup(t, "not-an-id"));
  const missing = await quiet(() => t.call("POST", "/v1/certificates/lookup", { body: {}, ip: "198.51.100.9" }));
  // Bodies are identical apart from the per-request request_id the app adds to every 404.
  const body = (r) => JSON.stringify({ ...r.json, request_id: undefined });
  assert.equal(unknown.status, 404);
  assert.equal(body(unknown), body(malformed));
  assert.equal(body(unknown), body(missing));
  assert.equal((await quiet(() => lookup(t, "GA-EXAMPLE-C-0000"))).json.status, "example");
  assert.deepEqual((await t.call("GET", "/v1/certificates/status", { origin: null })).json, { issuing: true });
  t.env.CERTIFICATES_ENABLED = undefined;
  const off = await quiet(() => lookup(t, certs(t)[0].id));
  assert.equal(body(off), body(unknown));
  assert.deepEqual((await t.call("GET", "/v1/certificates/status", { origin: null })).json, { issuing: false });
});

test("rate limit: the 31st lookup from one IP in 10 minutes is 429; logs carry no certificate id", async () => {
  const t = await shipped();
  const id = certs(t)[0].id;
  const { result, lines } = await captureLogs(async () => {
    const out = [];
    for (let i = 0; i < 31; i++) out.push((await lookup(t, id, "203.0.113.5")).status);
    return out;
  });
  assert.deepEqual(result.slice(0, 30), Array(30).fill(200));
  assert.equal(result[30], 429);
  assert.equal((await quiet(() => lookup(t, id, "203.0.113.6"))).status, 200);
  assert.ok(!lines.join("\n").includes(id));
});

test("title: Untitled by default; owner sets it and lookup returns it; validation; another account 404; a grant can read but not set; account deletion clears it, still valid", async () => {
  const t = await shipped();
  const id = certs(t)[0].id;
  const patch = (cookie, body) => quiet(() => t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie, body }));
  const own = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}/certificate`, { cookie: t.cookie, origin: null }));
  assert.deepEqual({ ...own.json, issued_at: 0 }, { certificate_id: id, status: "valid", public_title: null, issued_at: 0 });
  for (const bad of ["", "x".repeat(61), "<b>hi</b>", "line\nbreak", "a &amp; b", 42]) assert.equal((await patch(t.cookie, { public_title: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await patch(t.cookie, { public_title: "Morning 7", extra: 1 })).status, 400);
  const ok = await patch(t.cookie, { public_title: "  Morning 7  " });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.public_title, "Morning 7");
  assert.equal((await quiet(() => lookup(t, id))).json.title, "Morning 7");
  const stranger = seedMember(t.db, "stranger@example.test");
  const s2 = seedSession(t.db, stranger);
  assert.equal((await patch(s2.cookie, { public_title: "mine now" })).status, 404);
  assert.equal((await quiet(() => t.call("GET", `/v1/orders/${t.orderId}/certificate`, { cookie: s2.cookie, origin: null }))).status, 404);
  // A grant holder may read, not set.
  t.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, 'lookup', ?, ?)").run(stranger, t.orderId, 1, 9_999_999_999);
  assert.equal((await quiet(() => t.call("GET", `/v1/orders/${t.orderId}/certificate`, { cookie: s2.cookie, origin: null }))).status, 200);
  assert.equal((await patch(s2.cookie, { public_title: "mine now" })).status, 404);
  // Account deletion hook (#77).
  await t.db.batch([W.clearTitlesStatement(t.db, t.account)]);
  const after = await quiet(() => lookup(t, id));
  assert.equal(after.json.title, null);
  assert.equal(after.json.status, "valid");
});

test("full refund after shipment revokes in the same batch; lookup then returns only status and id; PATCH is 409; a partial refund does not revoke", async () => {
  const t = await shipped();
  const id = certs(t)[0].id;
  const cap = t.db.q("SELECT captured_minor c FROM orders WHERE id = ?", t.orderId)[0].c;
  const part = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
  pay.setRefund(part.provider_refund_id, "succeeded");
  await quiet(() => W.applyRefundEvent(t.env, pay.refunds.get(part.provider_refund_id)));
  assert.equal(certs(t)[0].status, "valid");
  const rest = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap - 100, reason: "ops", requestedBy: "ops:test" }));
  pay.setRefund(rest.provider_refund_id, "succeeded");
  await quiet(() => W.applyRefundEvent(t.env, pay.refunds.get(rest.provider_refund_id)));
  const [c] = certs(t);
  assert.equal(c.status, "revoked");
  assert.equal(c.revoked_reason, "full_refund");
  assert.equal(t.db.q("SELECT refunded_minor r FROM orders WHERE id = ?", t.orderId)[0].r, cap, "same batch as the refunded total");
  const r = await quiet(() => lookup(t, id));
  assert.deepEqual(r.json, { status: "revoked", certificate_id: id });
  assert.equal((await quiet(() => t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie: t.cookie, body: { public_title: "x" } }))).status, 409);
});

test("signed refund event: the refund-complete event and the revocation commit in one batch; when it fails once neither exists, and redelivery does both", async () => {
  const t = await shipped();
  const order = () => t.db.q("SELECT status, version, refunded_minor, captured_minor FROM orders WHERE id = ?", t.orderId)[0];
  const refundEvents = () => t.db.q("SELECT kind FROM order_events WHERE order_id = ? AND kind = 'refund_state'", t.orderId).length;
  const cap = order().captured_minor;
  const rf = await quiet(() => W.requestRefund(t.env, { orderId: t.orderId, amountMinor: cap, reason: "ops", requestedBy: "ops:test" }));
  assert.equal(certs(t)[0].status, "valid", "a requested refund does not revoke");
  pay.setRefund(rf.provider_refund_id, "succeeded");
  const before = order();
  const orig = t.db.batch.bind(t.db);
  let injected = 0;
  t.db.batch = (stmts) => {
    if (injected || !stmts.some((s) => /UPDATE certificates SET status = 'revoked'/.test(s.sql))) return orig(stmts);
    injected++;
    // Aborts only if both changes are visible inside the transaction.
    return orig([...stmts, t.db.prepare("INSERT INTO roles (id) SELECT c.id FROM certificates c JOIN orders o ON o.id = c.order_id WHERE c.status = 'revoked' AND o.refunded_minor = o.captured_minor")]);
  };
  const raw = providerEvent("refund.updated", rf.provider_refund_id);
  const post = (sig = signWebhook(raw)) => quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: raw, headers: { "Stripe-Signature": sig } }));
  assert.equal((await post(signWebhook(raw, "whsec_wrong"))).status, 400, "an unsigned event does nothing");
  assert.equal(injected, 0);
  assert.equal((await post()).status, 500);
  assert.equal(injected, 1, "both changes were in the aborted batch");
  assert.deepEqual(order(), before);
  assert.equal(refundEvents(), 0);
  assert.equal(certs(t)[0].status, "valid");
  assert.equal((await post()).status, 200);
  assert.equal(order().refunded_minor, cap);
  assert.equal(refundEvents(), 1);
  assert.deepEqual([certs(t)[0].status, certs(t)[0].revoked_reason], ["revoked", "full_refund"]);
});

test("a reprint driven to shipped and delivered keeps the order's one certificate", async () => {
  const t = await shipped();
  const [c] = certs(t);
  sup.advance(t.soid, "delivered");
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.hold + 200));
  const job = await quiet(() => W.createReprintJob(t.env, t.orderId, "cert-reprint-1"));
  assert.equal(job.seq, 2);
  const P2 = { order_id: t.orderId, job_id: job.id };
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", job.id)[0].h;
  await quiet(() => W.tick(t.env, P2, hold + 1));
  const soid = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", job.id)[0].s;
  assert.ok(soid && soid !== t.soid, "a second supplier order");
  sup.advance(soid, "shipped", { id: "shp_2" });
  await quiet(() => W.tick(t.env, P2, hold + 60));
  const ships = t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND to_status = 'shipped'", t.orderId)[0].n;
  assert.equal(ships, 2, "the order was shipped twice");
  assert.deepEqual(certs(t), [c]);
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P2, hold + 120));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "delivered");
  assert.deepEqual(certs(t), [c]);
});

test("ops revoke: admin only, audited with the order as target (no certificate id in the audit row), replay-safe", async () => {
  const t = await shipped();
  const id = certs(t)[0].id;
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "certificate test operator" }));
  }
  const body = { reason: "issued against a fraudulent order", idempotency_key: "cert-rv-0123456789abcdef" };
  const call = (email) => quiet(() => t.call("POST", `/v1/admin/certificates/${t.orderId}/revoke`, { headers: asOperator(email), body }));
  assert.equal((await call("support@example.test")).status, 403);
  assert.equal(certs(t)[0].status, "valid");
  const r = await call("admin@example.test");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((await call("admin@example.test")).json, r.json);
  assert.equal(certs(t)[0].status, "revoked");
  const rows = t.db.q("SELECT * FROM audit_log WHERE target_kind = 'certificate'");
  assert.equal(rows.filter((x) => x.outcome === "applied").length, 1);
  assert.ok(!JSON.stringify(rows).includes(id));
});

test("account deletion (#77) clears the owner's public titles in the grants batch; the certificate stays valid and verifiable", async () => {
  const t = await shipped({ ...ENV, ACCOUNT_DELETE_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test" });
  const set = await t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie: t.cookie, body: { public_title: "Summer field" } });
  assert.equal(set.status, 200, set.text);
  const other = await shipped();
  await other.call("PATCH", `/v1/orders/${other.orderId}/certificate`, { cookie: other.cookie, body: { public_title: "Another title" } });
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(Math.floor(Date.now() / 1000), t.account);
  const del = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "kdel0123456789abcdef" } }));
  assert.ok([200, 202].includes(del.status), del.text);
  const [c] = certs(t);
  assert.equal(c.public_title, null);
  assert.equal(c.status, "valid");
  const r = await lookup(t, c.id);
  assert.equal(r.json.status, "valid");
  assert.equal(r.json.title, null);
  assert.equal(certs(other)[0].public_title, "Another title", "another owner's title is untouched");
});

// #86 "owner session or order grant", reconciled with #230 (S05): the read
// is mounted behind requireOrderAccess("404"), so the status-link cookie
// (#65) reads its own order's certificate; title writes stay owner-only.
const tokenOf = (url) => /#t=([A-Za-z0-9_-]{43})$/.exec(url)[1];
let linkIp = 0;
async function linkCookie(t, orderId = t.orderId) {
  const r = await t.call("POST", "/v1/orders/link/exchange", { body: { token: tokenOf(await W.mintStatusLink(t.env, orderId)) }, ip: `203.0.113.${++linkIp % 250}` });
  assert.equal(r.status, 200, r.text);
  return `__Host-ga_o=${r.setCookies.map((c) => /^__Host-ga_o=([^;]*)/.exec(c)).find(Boolean)[1]}`;
}
// A second order of the same owner (seedOrder: real quote and order rows) in
// the same database, given its own certificate row.
async function secondOrder(t) {
  const { orderId: id } = await seedOrder(t.db, t.account);
  const cert = t.db.raw.prepare("SELECT * FROM certificates WHERE order_id = ?").get(t.orderId);
  const ccols = Object.keys(cert);
  const crow = { ...cert, id: "GA-C-" + "B".repeat(17), order_id: id, public_title: "Other order title" };
  t.db.raw.prepare(`INSERT INTO certificates (${ccols.join(", ")}) VALUES (${ccols.map(() => "?").join(", ")})`).run(...ccols.map((c) => crow[c]));
  return { id, certId: crow.id };
}

test("read via status link: own order 200 with the contract keys; another order, a revoked or expired link and no credentials are the same 404; a link never writes", async () => {
  const t = await shipped();
  const b = await secondOrder(t);
  const get = (cookie, id = t.orderId) => quiet(() => t.call("GET", `/v1/orders/${id}/certificate`, { ...(cookie ? { cookie } : {}), origin: null }));
  const patch = (cookie, body, id = t.orderId) => quiet(() => t.call("PATCH", `/v1/orders/${id}/certificate`, { cookie, body }));
  const link = await linkCookie(t);
  const r = await get(link);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json).sort(), ["certificate_id", "issued_at", "public_title", "status"]);
  assert.equal(r.json.certificate_id, certs(t)[0].id);
  assert.equal(r.headers.get("cache-control"), "no-store");
  // Scoped: A's link on B is the same 404 as no access.
  const nf = await get(null);
  assert.equal(nf.status, 404);
  const other = await get(link, b.id);
  assert.equal(other.status, 404);
  const body = (r) => JSON.stringify({ ...r.json, request_id: null });
  assert.equal(body(other), body(nf));
  assert.ok(!other.text.includes(b.certId));
  // B's own link reads B only.
  const linkB = await linkCookie(t, b.id);
  assert.equal((await get(linkB, b.id)).json.certificate_id, b.certId);
  assert.equal((await get(linkB)).status, 404);
  // A link never writes: PATCH needs a member session.
  const w = await patch(link, { public_title: "From the link" });
  assert.ok([401, 403].includes(w.status), `link PATCH ${w.status}`);
  assert.equal(certs(t)[0].public_title, null);
  // Stale link: revoked, then (fresh one) expired.
  t.db.raw.prepare("UPDATE order_access_sessions SET revoked_at = 1").run();
  assert.equal((await get(link)).status, 404);
  const link2 = await linkCookie(t);
  assert.equal((await get(link2)).status, 200);
  t.db.raw.prepare("UPDATE order_access_sessions SET expires_at = 1").run();
  assert.equal((await get(link2)).status, 404);
  assert.equal(body(await get(link2)), body(nf));
});

test("read via order grant: live grant reads, an expired or revoked grant is 404, a grant on A does not read B; only the owner's session writes the title", async () => {
  const t = await shipped();
  const b = await secondOrder(t);
  const stranger = seedMember(t.db, "grant-holder@example.test");
  const s2 = seedSession(t.db, stranger);
  const get = (cookie, id = t.orderId) => quiet(() => t.call("GET", `/v1/orders/${id}/certificate`, { cookie, origin: null }));
  const patch = (cookie, body) => quiet(() => t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie, body }));
  const now = Math.floor(Date.now() / 1000);
  t.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, 'lookup', ?, ?)").run(stranger, t.orderId, now, now + 3600);
  assert.equal((await get(s2.cookie)).status, 200);
  assert.equal((await get(s2.cookie, b.id)).status, 404, "grant on A does not read B");
  assert.equal((await patch(s2.cookie, { public_title: "grant write" })).status, 404, "grant holder cannot write");
  t.db.raw.prepare("UPDATE order_grants SET expires_at = ? WHERE account_id = ?").run(now - 1, stranger);
  assert.equal((await get(s2.cookie)).status, 404, "expired grant");
  t.db.raw.prepare("UPDATE order_grants SET expires_at = ?, revoked_at = ? WHERE account_id = ?").run(now + 3600, now, stranger);
  assert.equal((await get(s2.cookie)).status, 404, "revoked grant");
  // The owner reads both of their orders and is the only writer.
  assert.equal((await get(t.cookie, b.id)).status, 200);
  const ok = await patch(t.cookie, { public_title: "Owner title" });
  assert.equal(ok.status, 200);
  assert.equal(certs(t)[0].public_title, "Owner title");
  // A revoked owner session reads nothing.
  t.db.raw.prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ?").run(now, t.account);
  assert.equal((await get(t.cookie)).status, 404);
});

test("a certificate is issued when no poll saw 'shipped': delivered while a problem was open, or shipped while a dispute was open", async () => {
  const start = async () => {
    const t = await paidOrder({ env: ENV });
    t.hold = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
    t.p = { order_id: t.orderId, job_id: t.jobId };
    await quiet(() => W.tick(t.env, t.p, t.hold + 1));
    t.soid = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
    return t;
  };
  const a = await start();
  await quiet(() => W.advanceOrderStatus(a.env, a.orderId, "needs_attention", { kind: "supplier" }));
  await quiet(() => W.openAttention(a.env, a.orderId, a.jobId, "supplier_hold", "issue"));
  assert.equal(await quiet(() => W.advanceOrderStatus(a.env, a.orderId, "shipped", { kind: "supplier" })), "noop");
  await quiet(() => W.advanceOrderStatus(a.env, a.orderId, "delivered", { kind: "supplier" }, { basis: "supplier" }));
  assert.equal(a.db.q("SELECT status s FROM orders")[0].s, "delivered");
  assert.equal(certs(a).length, 1);

  const b = await start();
  const d = pay.dispute(b.db.q("SELECT payment_intent_id p FROM orders")[0].p);
  await quiet(() => W.applyDisputeEvent(b.env, d));
  sup.advance(b.soid, "shipped", { id: "shp_1" });
  await quiet(() => W.tick(b.env, b.p, b.hold + 60));
  assert.equal(certs(b).length, 0);
  pay.setDispute(d.id, "won");
  await quiet(() => W.applyDisputeEvent(b.env, pay.disputes.get(d.id)));
  assert.equal(b.db.q("SELECT status s FROM orders")[0].s, "shipped");
  assert.equal(certs(b).length, 1);
});
