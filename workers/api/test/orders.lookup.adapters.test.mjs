// REL-105 (#78) against the real order seams: the REL-400 orders table and
// the REL-405 order grants (migrations 0033-0036), through the real router.
// Synthetic orders, reserved test addresses, mock mail and mock Turnstile.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { consumerCookieFrom } from "./helpers/app.mjs";
import { loadModule } from "./helpers/app.mjs";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, seedOrder } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const { canonicalPublicNumber } = await loadModule("src/orders/lookupAdapters.ts", "lookup-adapters");
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const LOOKUP_ENV = {
  ORDER_LOOKUP_ENABLED: "1",
  TURNSTILE_MOCK: "1",
  MAIL_TRANSPORT: "mock",
  MAIL_HMAC_KEY: "m".repeat(40),
  EMAIL_CODE_KEY: "e".repeat(48),
  MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test",
};
// The acceptance address from #78: a reserved street in a fictional city. The
// response must not contain the postcode, so no random id may spell it (#294):
// a Dutch one has a space, which ids and order numbers never have.
const SENTINEL = { name: "Test Buyer", line1: "7 Sentinel Street", line2: "", city: "Example City", region: "", postal_code: "8000 UL", country: "NL" };

let ipN = 0;
const ip = () => `203.0.113.${(ipN = (ipN % 250) + 1)}`;
const start = (t, order_number, email, cookie) =>
  t.call("POST", "/v1/orders/lookup", { body: { order_number, email, turnstile_token: "mock-pass" }, ip: ip(), cookie });
const verify = (t, lookup_id, code, cookie) => t.call("POST", "/v1/orders/lookup/verify", { body: { lookup_id, code }, ip: ip(), cookie });
async function mailedCode(t, lookupId) {
  const r = await t.call("GET", `/v1/internal/mail-mock?idempotency_key=order_lookup:${lookupId}`);
  if (!r.json?.messages?.length) return null;
  return /\b(\d{6})\b/.exec(r.json.messages[0].text)[1];
}
const numberOf = (t, id = t.orderId) => t.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(id).public_number;

test("canonicalPublicNumber: normalised input back to GA-XXXXXXXXXX, Crockford O/I/L read as 0/1", () => {
  assert.equal(canonicalPublicNumber("GA7K2QX9AB01"), "GA-7K2QX9AB01");
  assert.equal(canonicalPublicNumber("GA7K2QX9ABOI"), "GA-7K2QX9AB01");
  assert.equal(canonicalPublicNumber("GA7K2QX9ABOL"), "GA-7K2QX9AB01");
  for (const bad of ["GA7K2QX9AB0", "GA7K2QX9AB0123", "XX7K2QX9AB01", "GA7K2QX9AB0U"]) assert.equal(canonicalPublicNumber(bad), null, bad);
});

test("paid order: number + snapshot email mails a code; the code attaches a 'lookup' grant on a new guest session", async () => {
  const t = await paidOrder({ env: LOOKUP_ENV, ship: SENTINEL });
  const num = numberOf(t);
  assert.match(num, /^GA-[0-9A-HJKMNP-TV-Z]{10}$/);

  // Typed in lower case, without the dash, with spaces: still the same order.
  const typed = " " + num.toLowerCase().replace("-", " ") + " ";
  const s = await start(t, typed, t.email.toUpperCase());
  assert.equal(s.status, 202);
  const code = await mailedCode(t, s.json.lookup_id);
  assert.ok(code, "a code is mailed for the matching pair");

  const v = await verify(t, s.json.lookup_id, code);
  assert.equal(v.status, 200);
  const guest = consumerCookieFrom(v.setCookies);
  assert.ok(guest, "verify issues a guest session when none exists");
  const grant = t.db.raw.prepare("SELECT g.*, a.kind FROM order_grants g JOIN accounts a ON a.id = g.account_id WHERE g.order_id = ?").get(t.orderId);
  assert.equal(grant.source, "lookup");
  assert.equal(grant.kind, "guest");
  assert.notEqual(grant.account_id, t.account, "the buyer's own account is not touched");
  assert.equal(grant.expires_at - grant.created_at, 120 * 86400, "grant lifetime follows ORDER_LINK_TTL_DAYS (default 120)");

  // The grant opens the order read with a masked destination and email only.
  const o = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: `__Host-ga_c=${guest}`, origin: null });
  assert.equal(o.status, 200, o.text);
  for (const leak of ["Sentinel", SENTINEL.postal_code, t.email, "Test Buyer", "pi_", "cs_"]) assert.ok(!o.text.includes(leak), `response leaks ${leak}`);
  // The order view (REL-403/504, S07) masks to country + masked postcode
  // today; #78's initials/city/country format is the owner's call.
  assert.equal(o.json.order.destination_masked.country, "NL");
  assert.ok(!JSON.stringify(o.json.order.destination_masked).includes(SENTINEL.postal_code));
});

test("an O typed for 0 or I/L for 1 still finds the order", async () => {
  const t = await paidOrder({ env: LOOKUP_ENV });
  const num = numberOf(t);
  if (!/[01]/.test(num.slice(3))) return; // nothing to mistype in this random number
  const typed = num.slice(0, 3) + num.slice(3).replace(/0/g, "O").replace(/1/g, "l");
  const s = await start(t, typed, t.email);
  assert.ok(await mailedCode(t, s.json.lookup_id));
});

test("no mail: wrong address, unknown number, malformed number, and an order still awaiting payment", async () => {
  const t = await paidOrder({ env: LOOKUP_ENV });
  const num = numberOf(t);
  const other = seedMember(t.db, "unpaid-buyer@example.test");
  const unpaid = await seedOrder(t.db, other, { snapshot: { contact_email: "unpaid-buyer@example.test" } });
  const cases = [
    [num, "someone-else@example.test"],
    ["GA-ZZZZZZZZZZ", t.email],
    ["GA12345", t.email],
    [numberOf(t, unpaid.orderId), "unpaid-buyer@example.test"],
  ];
  const shapes = new Set();
  for (const [n, e] of cases) {
    const r = await start(t, n, e);
    shapes.add(JSON.stringify({ s: r.status, k: Object.keys(r.json).sort(), st: r.json.status }));
    assert.equal(await mailedCode(t, r.json.lookup_id), null, `${n} / ${e}`);
  }
  assert.equal(shapes.size, 1, "every non-match answers alike");
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM order_lookups WHERE order_id IS NOT NULL").get().n, 0);
});

test("a lookup grant for order A reads order B as 404, with the unknown-order body", async () => {
  const a = await paidOrder({ env: LOOKUP_ENV });
  const s = await start(a, numberOf(a), a.email);
  const v = await verify(a, s.json.lookup_id, await mailedCode(a, s.json.lookup_id));
  const cookie = `__Host-ga_c=${consumerCookieFrom(v.setCookies)}`;
  const b = await seedOrder(a.db, a.account);
  const rb = await a.call("GET", `/v1/orders/${b.orderId}`, { cookie, origin: null });
  const ru = await a.call("GET", `/v1/orders/ord_${"0".repeat(32)}`, { cookie, origin: null });
  assert.equal(rb.status, 404);
  assert.equal(rb.text.replace(/"request_id":"[^"]*",?/, ""), ru.text.replace(/"request_id":"[^"]*",?/, ""));
  assert.equal((await a.call("GET", `/v1/orders/${a.orderId}`, { cookie, origin: null })).status, 200);
});

test("signed-in member: the grant lands on their own session; nothing sensitive in logs", async () => {
  const t = await paidOrder({ env: LOOKUP_ENV });
  const num = numberOf(t);
  const reader = seedMember(t.db, "reader@example.test");
  const { seedSession } = await import("./helpers/env.mjs");
  const rs = seedSession(t.db, reader);
  const { result: s, lines } = await captureLogs(() => start(t, num, t.email, rs.cookie));
  const code = await mailedCode(t, s.json.lookup_id);
  const v = await verify(t, s.json.lookup_id, code, rs.cookie);
  assert.equal(v.status, 200);
  assert.equal(t.db.raw.prepare("SELECT account_id FROM order_grants WHERE order_id = ? AND source = 'lookup'").get(t.orderId).account_id, reader);
  const blob = lines.join("\n");
  for (const secret of [num, num.replace("-", ""), t.email, code, s.json.lookup_id]) assert.ok(!blob.includes(secret), "log leak");
});
