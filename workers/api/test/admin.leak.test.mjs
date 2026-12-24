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
import { captureLogs } from "./helpers/env.mjs";
import { asOperator, installAccessFetch } from "./helpers/access.mjs";
import { loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { NAME, PHOTO, REF, artwork, personal, sentinelHits, setup } from "./leak/adminOrder.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
beforeEach(() => {
  W.resetAccessKeyCache?.();
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(async () => ({ ok: true }));
});
const QUEUES = ["needs_attention", "issues", "refund_failed", "disputed", "stuck", "reconciliation", "all"];
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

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
  const get = async (path, more = {}) => {
    const r = await t.call("GET", path, { headers: { ...h, ...more }, origin: null });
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
  await get("/v1/admin/audit?limit=100", { "X-Order-Ref": t.db.q("SELECT public_number AS n FROM orders WHERE id = ?", t.orderId)[0].n });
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
