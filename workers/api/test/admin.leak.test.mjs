// REL-509 (#76) leak crawl over the workbench API, with the REL-510a (#40)
// sentinels. Every GET /v1/admin/* route in src/index.ts is called as support
// and as admin, on every queue, with a paged audit read and an action. The
// sentinels are planted in the rows and objects behind the order (piece
// inputs, encrypted-recipe object, preview, draft, snapshot crop), and each
// response body is searched:
//  - artwork: the order's piece, proof and master ids, the master hash and
//    storage keys, any image URL, and the #40 constants (sample value,
//    window time, device and provider labels, recipe bytes, kept number,
//    preview number) never appear, in any encoding scan.mjs knows,
//    for either role;
//  - personal: the ship-to name, address line and email never appear for
//    support; for admin they appear only inside the order detail's
//    `contact` object and a support request's `contact_email`.
// Fake payments and the mock supplier; synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { SAMPLE_VALUE, WINDOW_START, DEVICE_LABEL, PROVIDER_LABEL, RECIPE_FRAGMENT, RESERVED, sentinelSeries, sentinelRecipe } from "./leak/sentinels.mjs";
import { scan } from "./leak/scan.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
beforeEach(() => {
  W.resetAccessKeyCache?.();
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(async () => ({ ok: true }));
});
const ENV = { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
const QUEUES = ["needs_attention", "issues", "refund_failed", "disputed", "stuck", "reconciliation", "all"];
const PREVIEW_NUMBER = "GA-SENTINEL-PREVIEW-0001";
const REF = "SR-0123456789";
const PHOTO = "synthetic support photo bytes";
const NAME = "Kundin Sentinel-Name-6Q";
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

// Everything the order was made from carries the sentinels, in the place a
// careless join, SELECT * or object read would pick them up.
function plant(t) {
  const run = (sql, ...a) => assert.equal(Number(t.db.raw.prepare(sql).run(...a).changes), 1, sql);
  const { pieceId } = t.proof;
  const now = Math.floor(Date.now() / 1000);
  const inputs = JSON.stringify({ series: sentinelSeries(), recipe: sentinelRecipe(), preview_number: PREVIEW_NUMBER });
  run("UPDATE piece_inputs SET kept_number = ? WHERE piece_id = ?", RESERVED.kept_number, pieceId);
  run("UPDATE pieces SET preview_key = ?, preview_sha256 = ? WHERE id = ?", `previews/${pieceId}.png`, "5e".repeat(32), pieceId);
  run("INSERT INTO drafts (account_id, draft_id, entry_path, style_id, step, created_at, updated_at, expires_at) VALUES (?, ?, 'import', ?, 3, ?, ?, ?)", t.account, PREVIEW_NUMBER, inputs, WINDOW_START, now, now + 3600);
  // The order detail loads the whole snapshot row; it is immutable, so the
  // guards are lifted for the plant only.
  t.db.raw.exec("DROP TRIGGER order_snapshots_immutable; DROP TRIGGER order_snapshots_sealed;");
  run("UPDATE order_snapshots SET crop_json = ? WHERE order_id = ?", inputs, t.orderId);
  t.bucket.put(`recipes/${pieceId}.bin`, inputs);
  t.bucket.put(`previews/${pieceId}.png`, PREVIEW_NUMBER);
  // Self-check: every sentinel is really there, and the scanner sees it.
  const rows = ["piece_inputs", "pieces", "drafts", "order_snapshots"].map((n) => JSON.stringify(t.db.q(`SELECT * FROM ${n}`)));
  const stored = [...rows, new TextDecoder().decode(t.bucket.objects.get(`recipes/${pieceId}.bin`).bytes)].join("\n");
  assert.deepEqual([...new Set(sentinelHits("planted", stored))].sort(), ["device_label", "kept_number", "preview_number", "provider_label", "recipe_fragment", "sample_value", "window_start"]);
}
function sentinelHits(name, text) {
  const hits = scan([{ name, kind: "http_out", content: text }]).map((f) => f.sentinel);
  for (const [k, v] of [["kept_number", RESERVED.kept_number], ["preview_number", PREVIEW_NUMBER]]) if (text.toLowerCase().includes(v.toLowerCase())) hits.push(k);
  return hits;
}

async function setup() {
  const t = await quiet(() => paidOrder({ env: ENV, ship: { ...ADDRESSES.DE, name: NAME, line1: RESERVED.postal_line } }));
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "leak crawl operator" }));
  }
  // An open issue and a refund put the order in more than one queue.
  t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_leak_1', ?, 'ops', 'other', 'operator note for the crawl', 'open', 'leak-issue-1', ?)").run(t.orderId, Math.floor(Date.now() / 1000));
  // A support request with a photo, and an open ledger mismatch, so that
  // every GET route has a row about this order to return.
  const now = Math.floor(Date.now() / 1000);
  t.photoKey = "support/sph_leak.jpg";
  t.db.raw.prepare("INSERT INTO support_requests (id, ref, account_id, order_id, category, description, contact_email, policy_flag, state, idempotency_key, created_at) VALUES ('srq_leak', ?, ?, ?, 'damaged', 'the corner is bent', ?, 'within_window', 'received', 'leak-support-1', ?)").run(REF, t.account, t.orderId, t.email, now);
  t.db.raw.prepare("INSERT INTO support_photos (id, request_id, seq, order_id, uploader_session_hash, r2_key, content_type, bytes, sha256, created_at) VALUES ('sph_leak', 'srq_leak', 1, ?, 'h', ?, 'image/jpeg', ?, 'x', ?)").run(t.orderId, t.photoKey, PHOTO.length, now);
  await t.bucket.put(t.photoKey, PHOTO);
  t.db.raw.prepare("INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, order_id, job_id, provider_ref, expected_json, actual_json, first_seen_at, last_seen_at, state) VALUES (?, 'leak-lm-1', 'lr_leak', 'amount_mismatch', 'critical', 'payment', ?, ?, 'pi_leak', '{\"amount_minor\":1}', '{\"amount_minor\":2}', ?, ?, 'open')").run(`lm_${"a".repeat(24)}`, t.orderId, t.jobId, now, now);
  plant(t);
  return t;
}

function artwork(t) {
  const o = t.db.q("SELECT piece_id, proof_id FROM orders WHERE id = ?", t.orderId)[0];
  const s = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  const p = t.db.q("SELECT piece_id, master_id, master_key, master_sha256 FROM proofs WHERE id = ?", o.proof_id)[0];
  const ids = [o.piece_id, o.proof_id, s.proof_id, s.master_id, s.master_key, s.ordered_master_key, s.master_sha256, p.piece_id, p.master_id, p.master_key, p.master_sha256];
  assert.ok(o.piece_id && o.proof_id && s.master_sha256 && p.master_key, "the order references a piece, proof and master");
  return [
    ...ids,
    String(SAMPLE_VALUE), String(WINDOW_START), DEVICE_LABEL, PROVIDER_LABEL, JSON.stringify(RECIPE_FRAGMENT), RECIPE_FRAGMENT.join(","), RESERVED.kept_number, PREVIEW_NUMBER, `recipes/${o.piece_id}`, `previews/${o.piece_id}`, t.photoKey,
  ].filter(Boolean);
}
const personal = (t) => [NAME, RESERVED.postal_line, t.email];
const IMAGE = /\.(png|jpe?g|webp|gif|tiff?)\b|masters\/|image_url|data:image/i;

// Every GET route registered under /v1/admin is in the crawl and answered 200
// (the audit list is 403 for support): a new route fails here until it is
// crawled.
const ROUTES = [...readFileSync(new URL("../src/index.ts", import.meta.url), "utf8").matchAll(/v1\.get\(\s*"(\/admin[^"]*)"/g)].map((m) => m[1]);
function covered(out, support) {
  assert.ok(ROUTES.length >= 8 && ROUTES.includes("/admin/orders/:id"), "the route table was read");
  for (const r of ROUTES) {
    const re = new RegExp(`^/v1${r.replace(/:[a-z]+/g, "[^/?]+")}(\\?|$)`);
    const want = support && r === "/admin/audit" ? 403 : 200;
    assert.ok(out.some((x) => re.test(x.path) && x.status === want), `GET /v1${r} was not crawled (${want})`);
  }
  // The rows about this order came back, so their absence of leaks means something.
  const ok = (p) => out.find((x) => x.path === p).json;
  assert.equal(ok("/v1/admin/reconciliation?state=open").items.length, 1);
  assert.equal(ok("/v1/admin/support?state=open").items.length, 1);
  assert.equal(ok("/v1/admin/orders?queue=reconciliation&limit=1").items.length, 1);
  assert.equal(ok(`/v1/admin/support/${REF}`).photos.length, 1);
  assert.equal(out.find((x) => x.path.endsWith("/photos/1")).text, PHOTO, "the customer's own photo bytes, not the artwork");
}

async function crawl(t, email) {
  const h = asOperator(email);
  const out = [];
  const get = async (path) => {
    const r = await t.call("GET", path, { headers: h, origin: null });
    out.push({ path, status: r.status, text: r.text, json: r.json });
    return r;
  };
  await get("/v1/admin/me");
  for (const q of QUEUES) {
    let cursor = null;
    let pages = 0;
    do {
      const r = await get(`/v1/admin/orders?queue=${q}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      cursor = r.json?.next_cursor ?? null;
    } while (cursor && ++pages < 5);
  }
  await get(`/v1/admin/orders/${t.orderId}`);
  const act = await t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: h, body: { action: "note", reason: "crawl note, nothing personal", idempotency_key: `leak-note-${email.split("@")[0]}-0123456789` } });
  out.push({ path: "POST note", status: act.status, text: act.text, json: act.json });
  const deny = await t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: h, body: { action: "refund", reason: "crawl refund attempt", idempotency_key: `leak-refund-${email.split("@")[0]}-0123456789`, params: { amount_minor: 100 } } });
  out.push({ path: "POST refund", status: deny.status, text: deny.text, json: deny.json });
  await get("/v1/admin/audit?limit=2");
  await get(`/v1/admin/audit?target_id=${t.orderId}`);
  for (const s of ["open", "acknowledged", "resolved"]) await get(`/v1/admin/reconciliation?state=${s}`);
  for (const s of ["open", "received", "in_review", "resolved", "closed"]) await get(`/v1/admin/support?state=${s}`);
  await get(`/v1/admin/support/${REF}`);
  await get(`/v1/admin/support/${REF}/photos/1`);
  covered(out, email.startsWith("support"));
  return out;
}

test("support: no artwork reference, image or personal field in any /v1/admin/* response", async () => {
  const t = await setup();
  const res = await quiet(() => crawl(t, "support@example.test"));
  assert.ok(res.length >= 12, "every route was called");
  assert.equal(res.find((r) => r.path === `/v1/admin/orders/${t.orderId}`).status, 200);
  assert.equal(res.find((r) => r.path === "POST refund").status, 403);
  assert.equal(res.find((r) => r.path === "/v1/admin/audit?limit=2").status, 403);
  for (const r of res) {
    assert.ok(r.text.length > 0, `${r.path}: empty body`);
    for (const s of [...artwork(t), ...personal(t)]) assert.ok(!r.text.includes(s), `${r.path} (${r.status}) leaks ${s.slice(0, 12)}…`);
    assert.deepEqual(sentinelHits(r.path, r.text), [], r.path);
    assert.ok(!IMAGE.test(r.text), `${r.path} carries an image reference`);
  }
});

test("admin: no artwork reference or image anywhere; personal fields only inside the order detail's contact and the support request's contact_email", async () => {
  const t = await setup();
  const res = await quiet(() => crawl(t, "admin@example.test"));
  const detail = res.find((r) => r.path === `/v1/admin/orders/${t.orderId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.contact.name, NAME, "admin sees the full contact");
  const request = res.find((r) => r.path === `/v1/admin/support/${REF}`);
  assert.equal(request.json.request.contact_email, t.email);
  assert.ok(res.find((r) => r.path === "/v1/admin/audit?limit=2").json.items.length > 0);
  for (const r of res) {
    for (const s of artwork(t)) assert.ok(!r.text.includes(s), `${r.path} (${r.status}) leaks ${s.slice(0, 12)}…`);
    assert.deepEqual(sentinelHits(r.path, r.text), [], r.path);
    assert.ok(!IMAGE.test(r.text), `${r.path} carries an image reference`);
    const rest = r === detail ? JSON.stringify({ ...r.json, contact: null }) : r === request ? JSON.stringify({ ...r.json, request: { ...r.json.request, contact_email: null } }) : r.text;
    for (const s of personal(t)) assert.ok(!rest.includes(s), `${r.path} leaks a personal field outside contact`);
  }
});
