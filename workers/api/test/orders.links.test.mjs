// REL-405 (#65): status link exchange, order-scoped access, no token in URLs.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const tokenOf = (url) => /#t=([A-Za-z0-9_-]{43})$/.exec(url)[1];
const accessCookie = (sc) => sc.map((c) => /^__Host-ga_o=([^;]*)/.exec(c)).find(Boolean)?.[1];
let ipN = 0;
const ip = () => `198.51.${++ipN % 250}.7`;

async function exchange(t, token, opts = {}) {
  return t.call("POST", "/v1/orders/link/exchange", { body: { token }, ip: ip(), ...opts });
}

test("mint: fragment link, random 43-char token, only its SHA-256 stored", async () => {
  const t = await paidOrder();
  const url = await W.mintStatusLink(t.env, t.orderId);
  assert.match(url, /^https:\/\/generatedart\.com\/orders\/view\/#t=[A-Za-z0-9_-]{43}$/);
  assert.ok(!url.includes("?"));
  const tok = tokenOf(url);
  const dump = JSON.stringify(t.db.q("SELECT * FROM order_links"));
  assert.ok(!dump.includes(tok));
  const { createHash } = await import("node:crypto");
  assert.ok(dump.includes(createHash("sha256").update(tok).digest("hex")));
  assert.notEqual(tokenOf(await W.mintStatusLink(t.env, t.orderId)), tok);
});

test("exchange: 200, host-only one-hour cookie, no-store; the cookie reads the order and its receipt", async () => {
  const t = await paidOrder();
  const tok = tokenOf(await W.mintStatusLink(t.env, t.orderId));
  const r = await exchange(t, tok);
  assert.equal(r.status, 200);
  assert.equal(r.json.order.id, t.orderId);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const sc = r.setCookies.find((c) => c.startsWith("__Host-ga_o="));
  assert.match(sc, /Max-Age=3600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  assert.ok(!/Domain=/i.test(sc));
  const cookie = `__Host-ga_o=${accessCookie(r.setCookies)}`;
  const o = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie, origin: null });
  assert.equal(o.status, 200);
  assert.equal(o.json.order.can_resume, false);
  const rc = await t.call("GET", `/v1/orders/${t.orderId}/receipt`, { cookie, origin: null });
  assert.equal(rc.status, 200);
  // Multi-use until expiry: the mailed link keeps working.
  assert.equal((await exchange(t, tok)).status, 200);
  assert.equal(t.db.q("SELECT exchange_count FROM order_links")[0].exchange_count, 2);
  // The cookie value is stored hashed only.
  assert.ok(!JSON.stringify(t.db.q("SELECT * FROM order_access_sessions")).includes(accessCookie(r.setCookies)));
});

test("unknown, expired and revoked tokens give byte-identical 404 bodies", async () => {
  const t = await paidOrder();
  const expired = tokenOf(await W.mintStatusLink(t.env, t.orderId, Math.floor(Date.now() / 1000) - 200 * 86400));
  const revoked = tokenOf(await W.mintStatusLink(t.env, t.orderId));
  t.db.raw.prepare("UPDATE order_links SET revoked_at = 1 WHERE exchange_count = 0 AND expires_at > ?").run(Math.floor(Date.now() / 1000));
  const bodies = [];
  for (const tok of ["A".repeat(43), expired, revoked]) {
    const r = await exchange(t, tok);
    assert.equal(r.status, 404);
    bodies.push(r.text.replace(/"request_id":"[^"]*",?/, ""));
  }
  assert.equal(new Set(bodies).size, 1);
  assert.match(bodies[0], /link_invalid/);
});

test("exchange guards: origin, content type, malformed token, rate limits", async () => {
  const t = await paidOrder();
  const tok = tokenOf(await W.mintStatusLink(t.env, t.orderId));
  assert.equal((await exchange(t, tok, { origin: "https://evil.example" })).status, 403);
  assert.equal((await exchange(t, tok, { origin: null })).status, 403);
  assert.equal((await t.call("POST", "/v1/orders/link/exchange", { body: "token=" + tok, headers: { "Content-Type": "application/x-www-form-urlencoded" }, ip: ip() })).status, 415);
  assert.equal((await exchange(t, "short")).status, 400);
  // 5 a minute per token (tolerate a minute rollover: loop twice the limit).
  let saw429 = false;
  for (let i = 0; i < 12; i++) if ((await exchange(t, tok)).status === 429) saw429 = true;
  assert.ok(saw429, "per-token limit");
  saw429 = false;
  for (let i = 0; i < 22; i++) if ((await exchange(t, "B".repeat(43), { ip: "203.0.113.9" })).status === 429) saw429 = true;
  assert.ok(saw429, "per-IP limit");
});

test("no route accepts the token in a URL, and those requests write nothing", async () => {
  const t = await paidOrder();
  const tok = tokenOf(await W.mintStatusLink(t.env, t.orderId));
  for (const path of [`/v1/orders/link/exchange?token=${tok}`, `/v1/orders/link/${tok}`, `/v1/orders/link/exchange/${tok}`, `/v1/orders/${t.orderId}?t=${tok}`]) {
    const r = await t.call("GET", path, { origin: null });
    assert.equal(r.status, 404, path);
    assert.ok(!r.setCookies.some((c) => c.startsWith("__Host-ga_o=")), path);
  }
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_access_sessions")[0].n, 0);
  assert.equal(t.db.q("SELECT exchange_count FROM order_links")[0].exchange_count, 0);
});

test("an order-access cookie for order A gets 404 for B and B's receipt, and no state-changing route", async () => {
  const a = await paidOrder();
  const otherAccount = seedMember(a.db, "b-buyer@example.test");
  const { orderId: bId } = await seedOrder(a.db, otherAccount);
  await driveTo(a.db, bId, "paid");
  const tokA = tokenOf(await W.mintStatusLink(a.env, a.orderId));
  const cookie = `__Host-ga_o=${accessCookie((await exchange(a, tokA)).setCookies)}`;
  const unknown = await a.call("GET", `/v1/orders/ord_${"0".repeat(32)}`, { cookie, origin: null });
  for (const p of [`/v1/orders/${bId}`, `/v1/orders/${bId}/receipt`]) {
    const r = await a.call("GET", p, { cookie, origin: null });
    assert.equal(r.status, 404, p);
    assert.equal(r.text.replace(/"request_id":"[^"]*",?/, ""), unknown.text.replace(/"request_id":"[^"]*",?/, ""), p);
  }
  // State-changing consumer routes read only __Host-ga_c.
  assert.equal((await a.call("POST", `/v1/orders/${a.orderId}/checkout`, { cookie, body: {} })).status, 401);
  assert.equal((await a.call("POST", "/v1/quotes", { cookie, body: { proof_id: a.proof.proofId, ship_to: {} } })).status, 401);
  // Ending the link session revokes it.
  assert.equal((await a.call("DELETE", "/v1/orders/link/session", { cookie })).status, 204);
  assert.equal((await a.call("GET", `/v1/orders/${a.orderId}`, { cookie, origin: null })).status, 404);
});

test("another member's session gets the same 404 as an unknown order; a lookup grant opens read access", async () => {
  const t = await paidOrder();
  const other = seedMember(t.db, "other-reader@example.test");
  const s = seedSession(t.db, other);
  const unknown = await t.call("GET", `/v1/orders/ord_${"0".repeat(32)}/receipt`, { cookie: s.cookie, origin: null });
  const foreign = await t.call("GET", `/v1/orders/${t.orderId}/receipt`, { cookie: s.cookie, origin: null });
  assert.equal(unknown.status, 404);
  assert.equal(foreign.status, 404);
  assert.equal(unknown.text.replace(/"request_id":"[^"]*",?/, ""), foreign.text.replace(/"request_id":"[^"]*",?/, ""));
  await W.attachOrderGrant(t.env, { accountId: other, orderId: t.orderId, source: "lookup", now: Math.floor(Date.now() / 1000) });
  const g = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: s.cookie, origin: null });
  assert.equal(g.status, 200);
  assert.equal(g.json.order.can_resume, false);
  // No credentials at all: the receipt says 401, the order read keeps its single 404.
  assert.equal((await t.call("GET", `/v1/orders/${t.orderId}/receipt`, { origin: null })).status, 401);
  assert.equal((await t.call("GET", `/v1/orders/${t.orderId}`, { origin: null })).status, 404);
});

test("the owner who opens a mailed link while signed in stays the owner; someone else signed in reads through the link", async () => {
  const t = await paidOrder();
  const r = await exchange(t, tokenOf(await W.mintStatusLink(t.env, t.orderId)));
  const link = `__Host-ga_o=${accessCookie(r.setCookies)}`;
  const read = async (cookie) => (await t.call("GET", `/v1/orders/${t.orderId}`, { cookie, origin: null })).json.order;
  const own = await read(`${link}; ${t.cookie}`);
  assert.ok(own.destination.name);
  assert.equal(own.actions.can_cancel, true);
  const other = seedSession(t.db, seedMember(t.db, "someone-else@example.test")).cookie;
  const seen = await read(`${link}; ${other}`);
  assert.deepEqual([seen.destination.name, seen.actions.can_cancel], [null, false]);
});

test("pay_until, piece_id and paper: the owner's read only; link, code and guest readers get null; another account gets 404", async () => {
  const t = await paidOrder({ deliver: false, env: { ORDER_PAYABLE_HOURS: "48" } });
  const at = `/v1/orders/${t.orderId}`, read = async (cookie) => (await t.call("GET", at, { cookie, origin: null })).json?.order;
  const piece = t.db.raw.prepare("SELECT piece_id FROM orders WHERE id = ?").get(t.orderId).piece_id;
  const seen = (o) => [o.pay_until, o.piece_id, o.items.map((i) => i.paper)];
  // the server's own window, counted from the order
  const own = await read(t.cookie);
  assert.deepEqual(seen(own), [own.created_at + 48 * 3600, piece, ["Cotton rag, matte"]]);

  const link = await exchange(t, tokenOf(await W.mintStatusLink(t.env, t.orderId)));
  const code = seedSession(t.db, seedAccount(t.db, "guest"));
  t.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES ((SELECT account_id FROM sessions ORDER BY rowid DESC LIMIT 1), ?, 'lookup', 1, 9999999999)").run(t.orderId);
  for (const cookie of [`__Host-ga_o=${accessCookie(link.setCookies)}`, code.cookie]) {
    const o = await read(cookie);
    assert.deepEqual([o.can_resume, ...seen(o)], [false, null, null, [null]]);
    assert.ok(!JSON.stringify(o).includes(piece));
  }
  const stranger = seedSession(t.db, seedMember(t.db, "stranger-fields@example.test"));
  assert.equal((await t.call("GET", at, { cookie: stranger.cookie, origin: null })).status, 404);

  t.db.raw.prepare("UPDATE orders SET created_at = created_at - 48 * 3600 WHERE id = ?").run(t.orderId);
  assert.deepEqual([(await read(t.cookie)).can_resume, (await read(t.cookie)).pay_until], [false, null], "over");
  await t.deliverWebhook();
  assert.deepEqual(seen(await read(t.cookie)), [null, piece, ["Cotton rag, matte"]], "paid: nothing left to pay");
  t.db.raw.prepare("UPDATE pieces SET status = 'deleting' WHERE id = ?").run(piece);
  assert.equal((await read(t.cookie)).piece_id, null, "a deleted piece is not linked");
});
