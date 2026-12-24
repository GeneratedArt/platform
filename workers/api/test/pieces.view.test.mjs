// REL-306 (#52) library and piece page: error mapping, provenance field
// list, delete consequence text, and the rule that the kept number never
// reaches a URL. Browser behaviour is in test/browser/pieces.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const A = await loadModule("client/lib/consumerApi.ts", "consumer-api");
const M = await loadModule("client/pieces/model.ts", "pieces-model");
const { STATUS_LABELS } = await loadModule("src/orders/list.ts", "orders-list");

const piece = {
  id: "0b7c3f2e-6a1d-4c8e-9f00-1234567890ab", is_sample: false, orderable: true, style_id: "flow", engine_version: "1.0.0",
  kept_at: 1_900_000_000, preview_url: "/v1/pieces/x/preview", kept_number: "f".repeat(64), capture_t_ms: 12000,
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
};

test("errorView maps each failure to one state", () => {
  const E = (kind, status, code, ra = null) => new A.ApiError(kind, status, code, ra);
  const cases = [
    [E("offline", 0, "offline"), "offline", true],
    [E("timeout", 0, "timeout"), "failed", true],
    [E("http", 401, "unauthorized"), "signin", false],
    [E("http", 403, "consent_required"), "consent", false],
    [E("http", 404, "not_found"), "notfound", false],
    [E("http", 422, "sample_not_orderable"), "sample", false],
    [E("http", 409, "sample_not_printable"), "sample", false],
    [E("http", 429, "rate_limited", 600), "rate", false],
    [E("http", 503, "storage_unavailable"), "failed", true],
    [E("http", 500, "error"), "failed", true],
    [new Error("x"), "failed", true],
  ];
  for (const [e, state, retry] of cases) {
    const v = A.errorView(e);
    assert.equal(v.state, state, e.code);
    assert.equal(v.retry, retry, e.code);
  }
  assert.match(A.errorView(E("http", 429, "rate_limited", 600)).message, /10 min/);
  assert.match(A.errorView(E("http", 401, "x"), "/pieces/").message, /\/account\/\?next=%2Fpieces%2F/);
});

test("consumerFetch: credentials included, offline check, timeout, typed http error", async () => {
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return new Response("{}", { status: 200 }); };
  await A.consumerFetch("/v1/pieces", { base: "https://api.test", fetchImpl: ok, online: () => true });
  assert.equal(seen.url, "https://api.test/v1/pieces");
  assert.equal(seen.init.credentials, "include");
  await assert.rejects(A.consumerFetch("/v1/pieces", { base: "", fetchImpl: ok, online: () => false }), (e) => e.kind === "offline");
  const hang = (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("a"), { name: "AbortError" }))));
  await assert.rejects(A.consumerFetch("/x", { base: "", fetchImpl: hang, online: () => true, timeoutMs: 10 }), (e) => e.kind === "timeout");
  const nf = async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  await assert.rejects(A.consumerFetch("/x", { base: "", fetchImpl: nf, online: () => true }), (e) => e.status === 404 && e.code === "not_found");
  const net = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(A.consumerFetch("/x", { base: "", fetchImpl: net, online: () => true }), (e) => e.kind === "offline");
});

test("provenance panel: exactly the seven D4 fields, capture time as animation time, no clock time or measured value", () => {
  const rows = M.provenanceRows(piece);
  assert.deepEqual(rows.map(([k]) => k), [...M.PROVENANCE_FIELDS]);
  assert.deepEqual(rows.map(([, v]) => v), ["Imported file", "Heart rate", "7–8 h", "Most of the window", "Flow", "1.0.0", "12.0 s into the animation"]);
  assert.equal(M.NO_DATES_SENTENCE, "No dates or measured values are stored.");
  for (const [, v] of rows) assert.ok(!/\b(19|20)\d\d\b|:\d\d|bpm/i.test(v), v);
});

test("description comes from the style only; links carry the piece id, never the kept number", () => {
  const d = M.describe(piece);
  assert.ok(d.length > 20);
  assert.ok(!/\d/.test(d));
  for (const href of [M.viewHref(piece.id), M.proofHref(piece.id)]) {
    assert.ok(href.includes(piece.id));
    assert.ok(!href.includes(piece.kept_number));
  }
});

test("coverage: every band the server stores has its own words", () => {
  const shown = ["full", "most", "partial", "sparse"].map((coverage_band) => Object.fromEntries(M.provenanceRows({ ...piece, provenance: { ...piece.provenance, coverage_band } })).Coverage);
  assert.deepEqual(shown, ["Complete", "Most of the window", "Partial", "Sparse"]);
});

const words = (line) => (typeof line === "string" ? line : line.map((x) => (typeof x === "string" ? x : x.text)).join(""));
const said = (groups) => groups.map((g) => `${g.title}: ${g.lines.map(words).join(" ")}`);
const links = (groups) => groups.flatMap((g) => g.lines).flatMap((l) => (typeof l === "string" ? [] : l.filter((x) => x.href).map((x) => x.href)));

test("delete text: what goes, the D12 tails and what stays, with the consent record and what withdrawing it does", () => {
  const base = M.deleteConsequences();
  assert.deepEqual(base.map((g) => g.title), ["Deleted now", "Still kept", "After that"]);
  const [gone, kept, after] = said(base);
  assert.match(gone, /recipe, the stored preview and the kept number, from our servers.*Print files .* not part of an order/);
  assert.match(kept, /record that you agreed to keep a recipe.*does not withdraw that agreement.*withdraw it under Account, Privacy\. That deletes every piece you have kept\./);
  assert.match(kept, /30 days and logs within 7 days/);
  assert.match(after, /cannot be undone.*your own device or in your wearable account is not touched/);
  assert.deepEqual(links(base), ["/account/privacy/"]);
});

test("delete text: what happens to the orders of the piece; name and address stay, without an end date; links only with the orders pages open", () => {
  const none = { unpaid_checkout: false, kept: null, kept_until: null }, base = said(M.deleteConsequences());
  assert.deepEqual(said(M.deleteConsequences(none)), base, "a server that lists no orders: nothing is said about them");
  assert.deepEqual(said(M.deleteConsequences(none, [])), ["No order uses this piece: Nothing is held back for a print.", ...base]);

  const paid = M.deleteConsequences({ unpaid_checkout: false, kept: ["snapshot", "ordered_master"], kept_until: null });
  assert.match(paid[0].lines[0], /does not cancel or refund it.*print file until the order is finished/);
  assert.equal(paid[0].lines[1], "We keep the record of each order, with your name, your email and the delivery address.");
  assert.match(M.deleteConsequences({ unpaid_checkout: false, kept: ["ordered_master"], kept_until: "2027-03-01T00:00:00.000Z" })[0].lines[0], /print file until 2027-03-01\.$/);
  const open = M.deleteConsequences({ unpaid_checkout: true, kept: null, kept_until: null });
  assert.match(open[0].lines[0], /checkout .* is closed\. You are not charged/);
  assert.deepEqual(said(open).slice(1), base);

  const o = (n, status_label, p) => ({ id: `ord_${n}`, public_number: `GA-${n}`, status_label, paid: p });
  const many = [o(3, "Awaiting payment", false), o(2, "Shipped", true), o(1, "In production", true)], on = { unpaid_checkout: true, kept: ["snapshot", "ordered_master"], kept_until: null };
  const all = M.deleteConsequences(on, many, true)[0];
  assert.match(all.lines[1], /2 paid orders.*does not cancel or refund them/);
  assert.deepEqual(all.lines.slice(-3).map(words), ["Order GA-3 · Awaiting payment", "Order GA-2 · Shipped", "Order GA-1 · In production"]);
  assert.deepEqual(links([all]), ["/orders/view/?o=ord_3", "/orders/view/?o=ord_2", "/orders/view/?o=ord_1"]);
  assert.deepEqual(links([M.deleteConsequences(on, many)[0]]), []);
  // an order cancelled before payment holds back no print, but its record stays
  assert.equal(M.deleteConsequences(none, [o(1, "Cancelled", false)])[0].title, "Orders for this piece");
});

test("after deleting: each order with what became of it; nothing is said about an order the page did not know was paid", () => {
  const o = (n, status_label, paid) => ({ id: `ord_${n}`, public_number: `GA-${n}`, status_label, paid }), kept = ["snapshot", "ordered_master"];
  assert.equal(M.AWAITING_PAYMENT, STATUS_LABELS.awaiting_payment, "the server's own label");
  const lines = (d) => M.deletedLines({ kept: null, kept_until: null, ...d }, false).map(words);
  const many = lines({ kept, orders: [o(4, "Awaiting payment", false), o(3, "Shipped", true), o(2, "Refunded", true), o(1, "Cancelled", false)] });
  assert.match(many[1], /^Deleting the piece did not cancel or refund its 2 paid orders\. We keep the print file/);
  assert.deepEqual(many.filter((l) => l.startsWith("Order ")), ["Order GA-4 · Checkout closed, not charged", "Order GA-3 · Shipped", "Order GA-2 · Refunded", "Order GA-1 · Cancelled"]);
  assert.ok(lines({ orders: [o(1, "Awaiting payment", false)] }).includes("Order GA-1 · Checkout closed, not charged"));
  // paid between the last read and the deletion
  const late = lines({ kept, orders: [o(1, "Awaiting payment", false)] });
  assert.match(late[1], /did not cancel or refund its paid order/);
  assert.ok(late.includes("Order GA-1"), late.join("\n"));
});

test("after deleting: what an order keeps is said again, never the piece id", () => {
  const order = [{ id: "ord_1", public_number: "GA-1", status_label: "Shipped", paid: true }];
  const t = M.deletedLines({ kept: ["snapshot", "ordered_master"], kept_until: null, orders: order }, true).map(words).join(" ");
  assert.match(t, /did not cancel or refund its paid order\. We keep the print file until.*your name, your email and the delivery address\. Order GA-1 · Shipped .*agreed to keep a recipe\. Backups/);
  const plain = M.deletedLines({ kept: null, kept_until: null, orders: [] }, true).map(words).join(" ");
  assert.ok(!/order/i.test(plain), plain);
});

test("library cards: source, signal, length and when it was kept, for each piece that has them", () => {
  assert.deepEqual(M.cardFacts({ ...piece, kept_at: 1_900_000_000 }), ["Imported file · Heart rate", "7–8 h", "Kept 2030-03-17, 17:46 UTC"]);
  assert.deepEqual(M.cardFacts({ ...piece, provenance: undefined, kept_at: null }), []);
});
