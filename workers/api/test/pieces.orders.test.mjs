// The orders of a piece on GET /v1/pieces/:id (id, public number, status label, paid) and the facts
// that tell cards apart on GET /v1/pieces. Owner only: another account, a status link and a lookup
// code open an order, never its piece. Real worker, fake payments; synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { loadModule } from "./helpers/app.mjs";
import { captureLogs, seedMember, seedSession } from "./helpers/env.mjs";
import { driveTo, loadCommerceWorker, paidOrder, seedOrder, seedProof } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const { encryptRecipe } = await loadModule("src/consumer/pieces/crypto.ts", "piece-crypto-orders");
beforeEach(() => { W.resetFakePayments(new W.FakePayments()); W.resetMockSupplier(new W.MockSupplier()); });

const KEY = randomBytes(32).toString("base64");
const ENV = {
  PIECE_KEY_V1: KEY, ORDER_LOOKUP_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40),
  MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", EMAIL_CODE_KEY: "e".repeat(48),
};
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const cookieOf = (r) => r.setCookies.map((c) => c.split(";")[0]).join("; ");
const PLAIN = { schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000, points_q16: [1, 2, 3] };
async function setup(o = {}) {
  const t = await paidOrder({ env: ENV, ...o });
  t.pieceId = t.proof.pieceId;
  await t.env.CONSUMER_BUCKET.put(`recipes/${t.pieceId}.bin`, await encryptRecipe(KEY, 1, t.pieceId, PLAIN));
  t.get = (cookie, id = t.pieceId) => quiet(() => t.call("GET", `/v1/pieces/${id}`, { cookie }));
  t.number = (id) => t.db.raw.prepare("SELECT public_number n FROM orders WHERE id = ?").get(id).n;
  return t;
}
/** The piece is bought in this order as well. */
function attach(t, orderId) {
  const line = { ...t.db.raw.prepare("SELECT * FROM order_lines WHERE order_id = ?").get(t.orderId), id: `ol_${orderId}_9`, order_id: orderId, line_no: 9 };
  t.db.raw.prepare(`INSERT INTO order_lines (${Object.keys(line).join(", ")}) VALUES (${Object.keys(line).map(() => "?").join(", ")})`).run(...Object.values(line));
}
/** One more order for the same piece, `at` seconds after the first. */
async function another(t, account, status, at) {
  const o = await seedOrder(t.db, account);
  if (status) await driveTo(t.db, o.orderId, status);
  t.db.raw.prepare("UPDATE orders SET created_at = (SELECT created_at FROM orders WHERE id = ?) + ? WHERE id = ?").run(t.orderId, at, o.orderId);
  return o.orderId;
}

test("the owner reads each order of the piece, newest first, with unpaid and cancelled ones; nothing else of the order", async () => {
  const t = await setup();
  const shipped = await another(t, t.account, "shipped", 10), unpaid = await another(t, t.account, null, 20), dropped = await another(t, t.account, "cancelled", 30);
  for (const o of [shipped, unpaid, dropped]) attach(t, o);
  t.db.raw.prepare("UPDATE orders SET paid_at = NULL WHERE id = ?").run(dropped);
  await another(t, t.account, "delivered", 40); // an order of another piece
  const r = await t.get(t.cookie);
  assert.equal(r.status, 200, r.text);
  const row = (id, status_label, paid) => ({ id, public_number: t.number(id), status_label, paid });
  assert.deepEqual(r.json.piece.orders, [row(dropped, "Cancelled", false), row(unpaid, "Awaiting payment", false), row(shipped, "Shipped", true), row(t.orderId, "Paid", true)]);
  assert.deepEqual(r.json.piece.on_delete, { unpaid_checkout: true, kept: ["snapshot", "ordered_master"], kept_until: null }, "as before");
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("a piece without an order answers an empty list; an order of another account is not told", async () => {
  const t = await setup();
  const { pieceId } = seedProof(t.db, t.account);
  await t.env.CONSUMER_BUCKET.put(`recipes/${pieceId}.bin`, await encryptRecipe(KEY, 1, pieceId, PLAIN));
  assert.deepEqual((await t.get(t.cookie, pieceId)).json.piece.orders, []);
  attach(t, await another(t, seedMember(t.db, "other@example.test"), "shipped", 10));
  assert.deepEqual((await t.get(t.cookie)).json.piece.orders.map((o) => o.id), [t.orderId]);
});

test("another account, no session, a status link and a lookup code read no piece and no order of it", async () => {
  const t = await setup();
  const other = seedSession(t.db, seedMember(t.db, "other@example.test")).cookie;
  assert.equal((await t.get(null)).status, 401);

  const token = new URL(await W.mintStatusLink(t.env, t.orderId)).hash.match(/[A-Za-z0-9_-]{20,}/)[0];
  const x = await quiet(() => t.call("POST", "/v1/orders/link/exchange", { body: { token } }));
  assert.equal(x.status, 200, x.text);
  const link = cookieOf(x);
  assert.equal((await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: link })).status, 200, "the link opens its order");

  const s = await quiet(() => t.call("POST", "/v1/orders/lookup", { body: { order_number: t.number(t.orderId), email: t.email, turnstile_token: "mock-pass" }, ip: "192.0.2.9" }));
  assert.equal(s.status, 202, s.text);
  const code = /\b\d{6}\b/.exec(t.db.raw.prepare("SELECT text x FROM mail_mock_outbox WHERE idempotency_key = ?").get(`order_lookup:${s.json.lookup_id}`).x)[0];
  const v = await quiet(() => t.call("POST", "/v1/orders/lookup/verify", { body: { lookup_id: s.json.lookup_id, code } }));
  assert.equal(v.status, 200, v.text);
  const lookup = cookieOf(v);
  assert.equal((await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: lookup })).status, 200, "the code opens its order");

  for (const [who, cookie] of [["another account", other], ["another account with the link", `${other}; ${link}`], ["link", link], ["code", lookup]]) {
    const r = await t.get(cookie);
    assert.ok([401, 404].includes(r.status), `${who}: ${r.status}`);
    assert.ok(!r.text.includes(t.orderId) && !r.text.includes(t.number(t.orderId)), who);
    assert.deepEqual((await t.call("GET", "/v1/pieces", { cookie })).json.pieces ?? [], [], who);
  }
});

test("the list says source, signal, length and coverage, not the kept number or the orders, and asks the database as often for one piece as for many", async () => {
  const t = await setup();
  const count = async () => {
    let n = 0;
    const prepare = t.db.prepare.bind(t.db);
    t.db.prepare = (sql) => { if (/\bpieces\b|\borders\b|\border_lines\b/.test(sql)) n++; return prepare(sql); };
    try { return { r: await t.call("GET", "/v1/pieces", { cookie: t.cookie }), n }; } finally { t.db.prepare = prepare; }
  };
  const first = await count();
  const [p] = first.r.json.pieces;
  assert.deepEqual(p.provenance, { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" });
  assert.deepEqual(Object.keys(p).sort(), ["engine_version", "id", "is_sample", "kept_at", "orderable", "preview_url", "provenance", "style_id"]);
  for (let i = 0; i < 3; i++) seedProof(t.db, t.account);
  const more = await count();
  assert.equal(more.r.json.pieces.length, 4);
  assert.equal(more.n, first.n);
});
