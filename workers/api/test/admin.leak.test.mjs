// REL-509 (#76) leak crawl over the workbench API, with the REL-510a (#40)
// sentinels. Every /v1/admin/* route is called as support and as admin, on
// every queue, with a paged audit read and an action, and each response
// body is searched:
//  - artwork: the order's piece, proof and master ids, the master hash and
//    storage keys, any image URL, and the #40 constants (sample value,
//    window time, device and provider labels, recipe bytes, kept number)
//    never appear for either role;
//  - personal: the ship-to name, address line and email never appear for
//    support; for admin they appear only inside the order detail's
//    `contact` object.
// Fake payments and the mock supplier; synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { SAMPLE_VALUE, WINDOW_START, DEVICE_LABEL, PROVIDER_LABEL, RECIPE_FRAGMENT, RESERVED } from "./leak/sentinels.mjs";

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
const NAME = "Kundin Sentinel-Name-6Q";
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

async function setup() {
  const t = await quiet(() => paidOrder({ env: ENV, ship: { ...ADDRESSES.DE, name: NAME, line1: RESERVED.postal_line } }));
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "leak crawl operator" }));
  }
  // An open issue and a refund put the order in more than one queue.
  t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_leak_1', ?, 'ops', 'other', 'operator note for the crawl', 'open', 'leak-issue-1', ?)").run(t.orderId, Math.floor(Date.now() / 1000));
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
    String(SAMPLE_VALUE), String(WINDOW_START), DEVICE_LABEL, PROVIDER_LABEL, JSON.stringify(RECIPE_FRAGMENT), RECIPE_FRAGMENT.join(","), RESERVED.kept_number,
  ].filter(Boolean);
}
const personal = (t) => [NAME, RESERVED.postal_line, t.email];
const IMAGE = /\.(png|jpe?g|webp|gif|tiff?)\b|masters\/|image_url|data:image/i;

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
    assert.ok(!IMAGE.test(r.text), `${r.path} carries an image reference`);
  }
});

test("admin: no artwork reference or image anywhere; personal fields only inside the order detail's contact", async () => {
  const t = await setup();
  const res = await quiet(() => crawl(t, "admin@example.test"));
  const detail = res.find((r) => r.path === `/v1/admin/orders/${t.orderId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.contact.name, NAME, "admin sees the full contact");
  assert.ok(res.find((r) => r.path === "/v1/admin/audit?limit=2").json.items.length > 0);
  for (const r of res) {
    for (const s of artwork(t)) assert.ok(!r.text.includes(s), `${r.path} (${r.status}) leaks ${s.slice(0, 12)}…`);
    assert.ok(!IMAGE.test(r.text), `${r.path} carries an image reference`);
    const rest = r === detail ? JSON.stringify({ ...r.json, contact: null }) : r.text;
    for (const s of personal(t)) assert.ok(!rest.includes(s), `${r.path} leaks a personal field outside contact`);
  }
});
