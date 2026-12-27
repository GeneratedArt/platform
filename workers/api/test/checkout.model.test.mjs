// Pure model for /checkout/, /checkout/return/ and /orders/view/ (#57, #59, #65, #68, #61).
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/checkout/model.ts", "checkout-model");

const quote = (o = {}) => ({
  id: "qt_" + "a".repeat(32), state: "open", proof_id: "pf_1", variant: { id: "v", size_label: "30 × 40 cm" }, currency: "EUR",
  item: { amount_minor: 8900 }, shipping: { amount_minor: 1100, method: "tracked", tracked: true, delivery_days: { min: 3, max: 5 } },
  total: { amount_minor: 10000, tax_included: true }, ship_to: { country: "DE", region: null, postal_code_masked: "10***" },
  terms_version: "t", created_at: 1000, expires_at: 2800, ...o,
});
const order = (o = {}) => ({
  id: "ord_" + "b".repeat(32), public_number: "GA-EXAMPLE-0001", status: "awaiting_payment", display_state: "abandoned", total_minor: 10000, currency: "EUR",
  created_at: 1000, items: [{ title: "Giclée print", size_label: "30 × 40 cm", qty: 1, unit_minor: 8900 }], shipping_minor: 1100,
  destination_masked: { country: "DE", postal_code: "10***" }, attempt: { state: "open", expires_at: 3000 }, can_resume: true, refunds: [], under_review: false, ...o,
});

test("ids and the status-link fragment: only #t=<43 base64url> is read", () => {
  assert.equal(M.fragmentToken("#t=" + "A".repeat(43)), "A".repeat(43));
  for (const h of ["", "#t=", "#t=" + "A".repeat(42), "#t=" + "A".repeat(44), "#x=" + "A".repeat(43), "#t=" + "A".repeat(43) + "&o=1", "#t=" + "A".repeat(42) + "!"]) assert.equal(M.fragmentToken(h), null, h);
  assert.ok(M.isOrderId("ord_" + "0".repeat(32)));
  assert.ok(!M.isOrderId("ord_x"));
  assert.ok(M.isQuoteId("qt_" + "f".repeat(32)));
  assert.ok(!M.isProofId("../x"));
});

test("local checks: required fields in form order, optional ones skipped, region required on request; one entry per field", () => {
  const e = M.localErrors(M.EMPTY_ADDRESS);
  assert.deepEqual(e.map((x) => x.field), ["name", "line1", "postal_code", "city", "country"]);
  assert.deepEqual(M.localErrors({ ...M.EMPTY_ADDRESS, name: "A", line1: "B", postal_code: "1", city: "C", country: "US" }, true).map((x) => x.field), ["region"]);
  const long = M.localErrors({ name: "x".repeat(71), line1: "B", line2: "", postal_code: "1", city: "C", region: "", country: "DE" });
  assert.deepEqual(long, [{ field: "name", code: "too_long" }]);
  const ctl = M.localErrors({ name: "A\u0007", line1: "B", line2: "", postal_code: "1", city: "C", region: "", country: "DE" });
  assert.deepEqual(ctl, [{ field: "name", code: "invalid_characters" }]);
  const s = M.errorSummary([{ field: "country", code: "required" }, { field: "postal_code", code: "invalid_format" }, { field: "postal_code", code: "required" }]);
  assert.deepEqual(s.map((x) => x.field), ["postal_code", "country"]);
  assert.equal(s[0].message, "This postal code does not match the country.");
});

test("normalise: NFC, trimmed, country upper-case; nothing invented", () => {
  const a = M.normalise({ name: "  Zoe\u0308 ", line1: "x", line2: "", postal_code: " 10115 ", city: "Berlin", region: "", country: "de" });
  assert.equal(a.name, "Zoë");
  assert.equal(a.postal_code, "10115");
  assert.equal(a.country, "DE");
});

test("quoteView: amounts only from the quote, tax words, expiry from state or time, zone with offset", () => {
  const v = M.quoteView(quote(), 2000, "Europe/Berlin");
  assert.equal(v.expired, false);
  assert.equal(v.total, new Intl.NumberFormat(undefined, { style: "currency", currency: "EUR" }).format(100));
  assert.deepEqual(v.rows.map((r) => r.label), ["Print · 30 × 40 cm", "Shipping · tracked", "Tax"]);
  assert.equal(v.rows[2].value, "Any tax we are registered to collect is inside the total");
  assert.equal(v.delivery, "3 to 5 working days after it ships");
  assert.match(v.validUntil, /^\d\d:\d\d \S+ \(UTC\+0[12]:00\)$/);
  assert.equal(M.quoteView(quote(), 2800).expired, true);
  assert.equal(M.quoteView(quote({ state: "superseded" }), 100).expired, true);
  assert.equal(M.clockWithZone(0, "UTC"), "00:00 UTC (UTC+00:00)");
  assert.match(M.clockWithZone(0, "America/New_York"), /^19:00 \S+ \(UTC−05:00\)$/);
});

test("orderKey: one Idempotency-Key per quote, reused after a reload", () => {
  const m = new Map();
  const kv = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  let i = 0;
  const rnd = () => `key${++i}`.padEnd(32, "0");
  const a = M.orderKey(kv, "qt_1", rnd), b = M.orderKey(kv, "qt_1", rnd), c = M.orderKey(kv, "qt_2", rnd);
  assert.equal(a, b);
  assert.notEqual(a, c);
  m.set("ga.checkout.key.qt_3", "bad key!");
  assert.notEqual(M.orderKey(kv, "qt_3", rnd), "bad key!");
});

test("a second payment goes back: the order's own state stays, with one sentence and one row of its own", () => {
  const twice = (state, x = {}) => order({ refunds: [{ amount_minor: 10000, state, created_at: 1, second_payment: true }], ...x });
  const own = (status) => M.orderNotice(order({ status }));
  for (const status of ["paid", "in_production", "delivered"]) {
    const back = M.orderNotice(twice("done", { status })), way = M.orderNotice(twice("pending", { status }));
    assert.equal(back.heading, own(status).heading, "not “Refunded in full.”");
    assert.equal(way.heading, own(status).heading, "not “Your refund is on its way.”");
    assert.deepEqual([back.tone, back.label], [own(status).tone, own(status).label]);
    assert.ok(back.body.startsWith(own(status).body));
    assert.match(back.body, /This order was paid more than once\. The extra €100\.00 was returned to the card it was paid with\. This changes nothing about your order\.$/);
    assert.match(way.body, /This order was paid more than once\. The extra €100\.00 is being returned to the card it was paid with\. Banks usually take 5 to 10 working days to show it\. This changes nothing about your order\.$/);
  }
  assert.deepEqual(M.refundRows(twice("done")), ["€100.00 · extra payment, returned"]);
  assert.deepEqual(M.refundRows(twice("pending")), ["€100.00 · extra payment, on its way"]);
  // It failed: still ours to fix, and said of the extra payment only.
  const f = M.orderNotice(twice("failed", { status: "in_production", owed_minor: 10000, refund_with_team: true }));
  assert.equal(f.label, "Refund failed · we still owe you €100.00");
  assert.match(f.body, /^This order was paid more than once, and our payment provider could not return the extra money to the card it was paid with\. This is ours to fix\./);
  const ownToo = order({ status: "refund_failed", owed_minor: 20000, refunds: [{ amount_minor: 10000, state: "failed", created_at: 1 }, { amount_minor: 10000, state: "failed", created_at: 2, second_payment: true }] });
  assert.match(M.orderNotice(ownToo).body, /^Our payment provider could not return the money to the card you paid with\. This is ours to fix\./, "the order's own refund failed as well");
  // The order's own refund is told as before, beside it.
  const both = order({ status: "refunded", refunds: [{ amount_minor: 10000, state: "done", created_at: 1 }, { amount_minor: 10000, state: "done", created_at: 2, second_payment: true }] });
  assert.equal(M.orderNotice(both).heading, "Refunded in full.");
  assert.match(M.orderNotice(both).body, /^€100\.00 was returned to the card you paid with\. .*This order was paid more than once\. The extra €100\.00 was returned/);
  assert.deepEqual(M.refundRows(both), ["€100.00 · returned", "€100.00 · extra payment, returned"]);
  // A part of the order's own payment goes back as well: both are said, each of its own money.
  const partToo = M.orderNotice(order({ status: "in_production", refunds: [{ amount_minor: 2500, state: "done", created_at: 1 }, { amount_minor: 10000, state: "done", created_at: 2, second_payment: true }] })).body;
  assert.match(partToo, /€25\.00 of what you paid was returned to the card you paid with\. This order was paid more than once\. The extra €100\.00 was returned/);
});

test("parseSavedCheckout: tolerant, bound to the proof and the account, no amounts", () => {
  assert.deepEqual(M.parseSavedCheckout(null, "pf_1", "a1"), { proof_id: "pf_1", account: "a1", address: null, quote_id: null, order_id: null, refill: null });
  assert.equal(M.parseSavedCheckout("{nope", "pf_1", "a1").quote_id, null);
  assert.equal(M.parseSavedCheckout(JSON.stringify({ proof_id: "pf_2", account: "a1", quote_id: "qt_" + "a".repeat(32) }), "pf_1", "a1").quote_id, null);
  const s = M.parseSavedCheckout(JSON.stringify({ proof_id: "pf_1", account: "a1", quote_id: "qt_" + "a".repeat(32), order_id: "evil", address: { name: "A", line1: 5, country: "de", total_minor: 1 } }), "pf_1", "a1");
  assert.equal(s.order_id, null);
  assert.equal(s.address.line1, "");
  assert.equal(s.address.country, "DE");
  assert.ok(!("total_minor" in s.address));
  assert.equal(s.refill, null);
  const refill = { order_id: "ord_" + "b".repeat(32), proof_ids: ["pf_1", "../x", 5] };
  assert.deepEqual(M.parseSavedCheckout(JSON.stringify({ proof_id: "cart", account: "a1", refill }), "cart", "a1").refill, { ...refill, proof_ids: ["pf_1"] });
  const mine = (account) => JSON.stringify({ proof_id: "cart", account, address: { name: "A" }, refill });
  assert.equal(M.parseSavedCheckout(mine("a1"), "cart", "a1").address.name, "A");
  for (const other of ["a2", undefined]) assert.deepEqual(M.parseSavedCheckout(mine(other), "cart", "a1"), M.parseSavedCheckout(null, "cart", "a1"));
});

test("checkoutFailure: each server code has one screen and one next action", () => {
  const f = (st, c, x) => M.checkoutFailure(st, c, x);
  assert.equal(f(409, "sample_not_printable").screen, "sample");
  assert.equal(f(422, "sample_not_orderable").screen, "sample", "the REL-305 guard's code too");
  assert.equal(f(403, "email_verification_required").screen, "email");
  assert.equal(f(409, "proof_not_approved").screen, "proof");
  assert.equal(f(409, "master_unavailable").screen, "proof");
  assert.deepEqual([f(422, "unshippable_country", { country: "JP" }).unshippable, f(422, "unshippable_country", { country: "JP" }).message], [true, "We do not deliver to Japan yet."]);
  assert.equal(f(409, "quote_expired").quoteExpired, true);
  assert.equal(f(409, "open_order_exists", { order_id: "ord_x" }).orderId, undefined, "never the order a press then pays");
  assert.deepEqual([f(409, "not_payable").screen, f(409, "not_payable").quoteExpired], ["quote", true]);
  assert.equal(f(409, "paid_order_exists", { order_id: "ord_x" }).duplicate, true);
  assert.equal(f(502, "payment_provider_unavailable", { order_id: "ord_x" }).retry, true);
  assert.equal(f(503, "checkout_closed").screen, "closed");
  assert.equal(f(401, "unauthenticated").screen, "signin");
  assert.equal(f(0, "offline").retry, true);
  for (const c of ["no_shipping_rate", "variant_unavailable"]) assert.match(f(409, c).message, /cannot/i);
});

test("printsText, and a cancelled unpaid order on the return page: never \"paid\", no way to pay it", () => {
  assert.equal(M.printsText([{ size: "30 × 40 cm", qty: 1 }]), "1 print · 30 × 40 cm");
  assert.equal(M.printsText([{ size: "30 × 40 cm", qty: 2 }, { size: "45 × 60 cm", qty: 1 }, { size: "30 × 40 cm", qty: 1 }]), "4 prints · 30 × 40 cm, 45 × 60 cm");
  assert.equal(M.printsText([{ size: null, qty: 1 }]), "1 print");
  const v = M.returnView(order({ status: "cancelled", display_state: null }));
  assert.equal(v.heading, "This order is cancelled. Nothing was charged.");
  assert.deepEqual(v.actions, ["track"]);
  assert.doesNotMatch(v.body, /kept|order the print again/, "a deleted piece or several: nothing to go back to");
  assert.deepEqual(M.returnView(order({ status: "cancelled", display_state: null, piece_id: "p" })).actions, ["piece", "again"]);
});

test("returnView: the result comes from display_state; pending polls and offers no pay button", () => {
  assert.deepEqual(M.returnView(order({ status: "paid", display_state: "paid" })).actions, ["receipt", "track"]);
  const p = M.returnView(order({ display_state: "pending" }));
  assert.equal(p.heading, "We are confirming with the bank. You do not need to pay again.");
  assert.equal(p.poll, true);
  assert.deepEqual(p.actions, ["check"]);
  const ck = M.returnView(order({ display_state: "checking" }));
  assert.deepEqual([ck.actions, ck.poll], [["check"], true], "checking: polls, no pay button");
  assert.doesNotMatch(ck.heading + ck.body, /not paid|nothing was charged/i);
  assert.deepEqual(M.returnView(order({ display_state: "declined" })).actions, ["retry"]);
  assert.match(M.returnView(order({ display_state: "declined" })).body, /only ever one open payment page/);
  assert.deepEqual(M.returnView(order({ display_state: "expired" })).actions, ["newpage"]);
  assert.deepEqual(M.returnView(order({ display_state: "abandoned" })).actions, ["resume", "cancel"]);
  for (const st of ["pending", "checking"]) assert.ok(!M.returnView(order({ display_state: st, pay_until: 90000 })).actions.includes("cancel"), st);
  assert.match(M.returnView(order({ display_state: "abandoned", pay_until: 86400 }), "UTC").body, /You can pay until 2 January 1970, 00:00 UTC \(UTC\+00:00\)\. After that the order closes by itself\.$/);
  assert.doesNotMatch(M.returnView(order({ display_state: "abandoned" })).body, /pay until|day/, "no time from the server, no time on the page");
  assert.deepEqual(M.returnView(order({ display_state: "abandoned", can_resume: false })).actions, ["track"], "not payable: no pay button");
  assert.deepEqual(M.returnView(order({ display_state: null, status: "paid_unfulfillable" })).actions, ["track"]);
});

test("timelineOf: server timeline wins; fallback has exactly one current step and no invented dates", () => {
  const server = [{ key: "placed", state: "done", at: 1, label: "Placed" }];
  assert.equal(M.timelineOf(order({ timeline: server })), server);
  for (const st of ["awaiting_payment", "paid", "in_production", "shipped"]) {
    const tl = M.timelineOf(order({ status: st }));
    assert.equal(tl.filter((x) => x.state === "current").length, 1, st);
    assert.deepEqual(tl.filter((x) => x.at !== null).map((x) => x.key), ["placed"], st);
    assert.ok(tl.every((x) => x.label), st);
  }
  assert.equal(M.timelineOf(order({ status: "delivered" })).filter((x) => x.state === "current").length, 0);
  assert.equal(M.timelineOf(order({ status: "cancelled" })).at(-1).state, "problem");
});

test("orderNotice: refund failed, then pending, then under review; refunded in full; text for every state", () => {
  assert.equal(M.orderNotice(order({ status: "paid", refunds: [{ amount_minor: 10000, state: "failed", created_at: 1 }] })).heading, "The refund did not go through.");
  assert.match(M.orderNotice(order({ status: "paid", refunds: [{ amount_minor: 10000, state: "failed", created_at: 1 }] })).body, /You do not need to pay again or order again/);
  assert.equal(M.orderNotice(order({ status: "paid", refunds: [{ amount_minor: 10000, state: "pending", created_at: 1 }] })).heading, "Your refund is on its way.");
  assert.equal(M.orderNotice(order({ status: "disputed", under_review: true })).heading, "This order is under review.");
  assert.equal(M.orderNotice(order({ status: "refunded", refunds: [{ amount_minor: 10000, state: "done", created_at: 1 }] })).heading, "Refunded in full.");
  assert.equal(M.orderNotice(order({ status: "cancelled", refunds: [{ amount_minor: 100, state: "done", created_at: 1 }] })).heading, "Partly refunded.");
  for (const st of ["paid", "in_production", "shipped", "delivered", "awaiting_payment", "cancelled"]) assert.ok(M.orderNotice(order({ status: st })).heading, st);
});

test("a part that goes back leaves the order's own heading, label and text, and is a sentence after them", () => {
  const part = (state) => [{ amount_minor: 2500, state, created_at: 1 }];
  const more = { in_production: {}, shipped: { shipments: [{ carrier: "SynthPost", tracking_number: "SYN1", tracking_url: null, shipped_at: 1 }] }, delivered: { delivery: { estimate: null, delivered_at: 5, basis: "carrier" } }, needs_attention: { attention: { reason: "other", deadline_at: null } }, disputed: { under_review: true }, in_hold: { reprint: { reported: false } } };
  for (const [status, x] of Object.entries(more)) {
    const own = M.orderNotice(order({ status, ...x }));
    for (const [state, words] of [["pending", "€25.00 of what you paid is being returned to the card you paid with. Banks usually take 5 to 10 working days to show it."], ["done", "€25.00 of what you paid was returned to the card you paid with."]]) {
      assert.deepEqual(M.orderNotice(order({ status, ...x, refunds: part(state) })), { ...own, body: `${own.body} ${words}` }, `${status} ${state}`);
    }
  }
  assert.match(M.orderNotice(order({ status: "shipped", ...more.shipped, refunds: part("done") })).body, /^Tracking number SYN1\./);
});

test("a state with something to say never has an empty text", () => {
  const own = { destination: { name: "A", city: "B", postal_code: "1", country: "DE" }, display_state: "paid", actions: { can_cancel: false } };
  assert.equal(M.orderNotice(order({ ...own, status: "paid_unfulfillable", partner_has: "sent" })).body, "We could not start your print. A refund follows.");
  assert.equal(M.orderNotice(order({ ...own, status: "in_hold" })).body, "Production is the next step. This page shows when it starts.");
});

test("safeTrackingUrl: https only", () => {
  assert.equal(M.safeTrackingUrl("https://carrier.example/t/1"), "https://carrier.example/t/1");
  for (const u of ["http://carrier.example/t", "javascript:alert(1)", "data:text/html,x", "", null, "not a url"]) assert.equal(M.safeTrackingUrl(u), null, String(u));
});

// ── /orders/view/ against S07's #198/#200/#202 contract ──────────────────
const ST = await loadModule("src/orders/state.ts", "checkout-model-state");
const ord = (o = {}) => ({ id: "ord_x", public_number: "GA-1", status: "paid", display_state: null, total_minor: 1345, currency: "EUR", created_at: 1, items: [], shipping_minor: 111, destination_masked: { country: "DE", postal_code: "10•••" }, attempt: null, can_resume: false, ...o });

test("every server order status has words; none falls back to 'In progress'", () => {
  for (const s of ST.ORDER_STATUSES) assert.notEqual(M.statusWords(s), "In progress", s);
});

test("delivery evidence names its basis; an estimate says there is no carrier scan", () => {
  assert.match(M.deliveryText(ord({ delivery: { estimate: null, delivered_at: 86400, basis: "carrier" } }), "UTC"), /Confirmed by the carrier's tracking\.$/);
  assert.match(M.deliveryText(ord({ delivery: { estimate: null, delivered_at: 86400, basis: "supplier" } }), "UTC"), /as reported by our print partner\.$/);
  assert.match(M.deliveryText(ord({ delivery: { estimate: null, delivered_at: 86400, basis: "estimate" } }), "UTC"), /^Estimated delivered .*no carrier scan/);
  assert.match(M.deliveryText(ord({ delivery: { estimate: { from: 86400, to: 172800 }, delivered_at: null, basis: null } }), "UTC"), /^Expected between .* An estimate, not a promise\.$/);
  assert.equal(M.deliveryText(ord({ delivery: { estimate: null, delivered_at: null, basis: null } })), null);
});

test("attention: only the owner of an address hold is asked to act; other reasons say nothing is needed; refunds and review come first", () => {
  const a = { reason: "address", deadline_at: 172800 };
  assert.equal(M.orderNotice(ord({ status: "needs_attention", attention: a, actions: { can_fix_address: true } })).heading, "Please check your delivery address.");
  assert.equal(M.orderNotice(ord({ status: "needs_attention", attention: a, actions: { can_fix_address: false } })).heading, "We need a corrected delivery address.");
  const other = M.orderNotice(ord({ status: "needs_attention", attention: { reason: "supplier_hold", deadline_at: 172800 } }));
  assert.equal(other.heading, "We are looking into this order.");
  assert.match(other.body, /Nothing is needed from you\. We decide by .*full refund\./);
  assert.equal(M.orderNotice(ord({ attention: a, refunds: [{ amount_minor: 1, state: "failed", created_at: 1 }] })).heading, "The refund did not go through.");
  assert.equal(M.orderNotice(ord({ attention: a, under_review: true })).heading, "This order is under review.");
});

test("deliver to: the #200 destination when present (owner sees name and postal code), else the masked one", () => {
  assert.equal(M.deliverTo(ord({ destination: { name: "Test Käuferin", city: "Berlin", postal_code: "10117", country: "DE" } })), "Test Käuferin, 10117 Berlin, Germany");
  assert.equal(M.deliverTo(ord({ destination: { name: null, city: "Berlin", postal_code: null, country: "DE" } })), "Berlin, Germany");
  assert.equal(M.deliverTo(ord()), "10••• · Germany");
});

test("report a problem: local checks and every server refusal in words", () => {
  assert.equal(M.issueLocalError("", "x"), "Choose what went wrong.");
  assert.equal(M.issueLocalError("damage", "   "), "Describe the problem in a sentence or two.");
  assert.match(M.issueLocalError("damage", "x".repeat(1001)), /1000 characters\. It is 1001 now\./);
  assert.equal(M.issueLocalError("not_received", "Nothing yet."), null);
  for (const [st, code, re] of [[409, "issue_limit", /three open reports/], [409, "order_not_paid", /once the order is paid/], [429, "rate_limited", /several reports today/], [422, "invalid_request", /could not read/], [404, "not_found", /could not find/]]) assert.match(M.issueFailure(st, code), re, code);
  assert.deepEqual(M.ISSUE_TYPES.map((t) => t.type), ["damage", "not_received", "address", "other"]);
});

test("address fix refusals in words; a country change points to a refund", () => {
  assert.match(M.addressFixFailure(422, "country_change_not_allowed"), /country cannot change.*refund/);
  assert.match(M.addressFixFailure(409, "no_action_needed"), /no longer needs/);
  assert.match(M.addressFixFailure(429, "rate_limited"), /Too many tries/);
});

test("order page wording: owed amounts, the print partner and why cancel is gone follow the server's fields, never the other flags", () => {
  const own = { destination: { name: "A", city: "B", postal_code: "1", country: "DE" }, display_state: "paid" };
  const failed = [{ amount_minor: 100, state: "failed", created_at: 1 }];
  const n = (o) => M.orderNotice(order({ ...own, ...o }));
  assert.match(n({ status: "refund_failed", refunds: failed, owed_minor: 300 }).label, /we still owe you €3\.00/);
  assert.doesNotMatch(JSON.stringify(n({ status: "delivered", refunds: failed, owed_minor: null })), /€|owe/, "not on record: no amount");
  assert.equal(n({ status: "refunded", refunds: [...failed, { amount_minor: 10000, state: "done", created_at: 2 }], owed_minor: 0 }).heading, "Refunded in full.");
  assert.deepEqual(M.refundRows(order({ refunds: failed, owed_minor: null })), ["Did not go through"]);
  // a person handles it only while it is in their queue
  for (const owed_minor of [300, null]) {
    assert.match(n({ status: "delivered", refunds: failed, owed_minor, refund_with_team: true }).body, /A person on our team now handles this refund/);
    const alone = n({ status: "delivered", refunds: failed, owed_minor, refund_with_team: false }).body;
    assert.doesNotMatch(alone, /person|team/);
    assert.match(alone, /Contact support if the money has not reached you\.$/);
  }
  assert.deepEqual(M.refundRows(order({ refunds: failed, owed_minor: 0 })), []);
  // sent before it was cancelled, or not known: nothing is claimed about printing
  for (const partner_has of ["sent", "unknown", undefined]) assert.doesNotMatch(n({ status: "cancelled", partner_has }).body, /Nothing was printed/);
  assert.match(n({ status: "cancelled", partner_has: "nothing" }).body, /^Nothing was printed/);
  assert.match(M.partnerText(order({ status: "cancelled", partner_has: "sent" })), /^The image file/);
  assert.match(M.partnerText(order({ status: "cancelled", partner_has: "unknown" })), /It may have/);
  // cancel: from the status
  for (const status of ["paid", "in_hold", "needs_attention", "disputed", "cancel_requested", "delivered"]) assert.equal(M.cancelGone(order({ status, actions: { can_cancel: false } })), null, status);
  for (const status of ["submitting", "in_production", "shipped"]) assert.match(M.cancelGone(order({ status })), /can no longer be cancelled/, status);
  assert.equal(M.cancelGone(order({ status: "in_production", reprint: { reported: false } })), null);
  // an estimate is not a delivery
  const guess = n({ status: "delivered", delivery: { estimate: null, delivered_at: 5, basis: "estimate" } });
  assert.deepEqual([guess.heading, guess.tone], ["Your print should have arrived.", "info"]);
  // closed before payment
  assert.doesNotMatch(JSON.stringify(n({ status: "cancelled", display_state: null, piece_id: "p", partner_has: "nothing" })), /refund|paid/i);
});
