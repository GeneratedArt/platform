// REL-306 (#52) library and piece page: error mapping, provenance field
// list, delete consequence text, and the rule that the kept number never
// reaches a URL. Browser behaviour is in test/browser/pieces.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const A = await loadModule("client/lib/consumerApi.ts", "consumer-api");
const M = await loadModule("client/pieces/model.ts", "pieces-model");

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

test("delete text: the D12 tails, and what happens to an order of the piece", () => {
  const base = M.deleteConsequences();
  assert.equal(base.length, 3);
  assert.match(base.join(" "), /30 days/);
  assert.match(base.join(" "), /7 days/);
  assert.match(base.join(" "), /cannot be undone/);
  assert.deepEqual(M.deleteConsequences({ unpaid_checkout: false, kept: null, kept_until: null }), base);
  const paid = M.deleteConsequences({ unpaid_checkout: false, kept: ["snapshot", "ordered_master"], kept_until: null });
  assert.match(paid[0], /does not cancel or refund it.*print file until the order is finished/);
  assert.match(M.deleteConsequences({ unpaid_checkout: false, kept: ["ordered_master"], kept_until: "2027-03-01T00:00:00.000Z" })[0], /print file until 2027-03-01\.$/);
  const open = M.deleteConsequences({ unpaid_checkout: true, kept: null, kept_until: null });
  assert.match(open[0], /checkout .* is closed\. You are not charged/);
  assert.deepEqual(open.slice(1), base);
});
