// REL-205 (#72): the pure parts of the connect panel — entry decision, token outcome, return
// parameter, list states, window → picker candidates, read window → Series, mock adapter.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const flow = await loadModule("client/connect/flow.ts", "connect-flow-72");
const cand = await loadModule("client/connect/candidates.ts", "connect-candidates-72");
const mock = await loadModule("client/connect/mockAdapter.ts", "connect-mock-adapter-72");
const panel = await loadModule("client/connect/panel.ts", "connect-panel-72");

const P = (o = {}) => ({ key: "mock", configured: true, access: "open", invited: true, scopes: [], connection: { state: "none" }, ...o });

test("decideEntry follows the state table", () => {
  assert.equal(flow.decideEntry(null, true), "not_open");
  assert.equal(flow.decideEntry(P({ configured: false }), true), "not_open");
  assert.equal(flow.decideEntry(P({ connection: { state: "pending" } }), true), "abandoned");
  assert.equal(flow.decideEntry(P({ connection: { state: "pending" } }), true, true), "leaving", "a return is never shown as abandoned");
  assert.equal(flow.decideEntry(P(), false), "consent");
  assert.equal(flow.decideEntry(P({ access: "invite_only", invited: false }), true), "invite");
  assert.equal(flow.decideEntry(P({ access: "invite_only", invited: false }), false), "consent", "consent comes before the invite");
  assert.equal(flow.decideEntry(P({ access: "invite_only", invited: true }), true), "leaving");
});

test("outcomeOf: the token answer decides, never the query value", () => {
  assert.deepEqual(flow.outcomeOf(200, { access_token: "t", api_base: "b", scopes_granted: ["a"], scopes_missing: [] }), { state: "granted", token: "t", api_base: "b", scopes_granted: ["a"], scopes_missing: [] });
  assert.equal(flow.outcomeOf(200, { access_token: "t", scopes_missing: ["sleep"] }).state, "partial");
  assert.equal(flow.outcomeOf(403, { error: "consent_required", purpose: "make_artwork" }).state, "consent_required", "withdrawn while at the provider");
  assert.equal(flow.outcomeOf(500, { error: "consent_required" }).state, "error");
  assert.equal(flow.outcomeOf(409, { error: "connect_denied" }).state, "denied");
  assert.equal(flow.outcomeOf(409, { error: "connect_expired" }).state, "expired");
  assert.equal(flow.outcomeOf(409, { error: "connect_already_used" }).state, "expired", "a reload after a grant");
  for (const [s, e] of [[409, "connect_error"], [409, "connect_not_returned"], [502, "provider_exchange_failed"], [503, "connect_unconfigured"], [0, "network"]]) assert.equal(flow.outcomeOf(s, { error: e }).state, "error", e);
  assert.equal(flow.outcomeOf(200, {}).state, "error", "200 without a token");
});

test("return parameter: detected and removed with replaceState, other parameters kept", () => {
  assert.equal(flow.hasReturnParam({ search: "?connect=granted" }), true);
  assert.equal(flow.hasReturnParam({ search: "?x=1" }), false);
  const calls = [];
  flow.clearReturnParam({ href: "https://generatedart.com/make/?connect=granted&step=1#s" }, { state: null, replaceState: (...a) => calls.push(a) });
  assert.deepEqual(calls, [[null, "", "/make/?step=1#s"]]);
  flow.clearReturnParam({ href: "https://generatedart.com/make/?connect=denied" }, { state: { a: 1 }, replaceState: (...a) => calls.push(a) });
  assert.deepEqual(calls[1], [{ a: 1 }, "", "/make/"]);
  flow.clearReturnParam({ href: "https://generatedart.com/make/" }, { state: null, replaceState: () => assert.fail("no change") });
});

test("origin id: stored before leaving, read once", () => {
  const m = new Map();
  const store = { setItem: (k, v) => m.set(k, v), getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) };
  globalThis.window = { GA_API_BASE: "https://api.generatedart.com" };
  try {
    assert.equal(flow.beginLeaving("mock", "make", "make-connect-card", store), "https://api.generatedart.com/v1/connect/mock/start?return=make");
    assert.deepEqual([...m], [["ga.connect.origin", "make-connect-card"]]);
    assert.equal(flow.takeOrigin(store), "make-connect-card");
    assert.equal(flow.takeOrigin(store), null);
  } finally { delete globalThis.window; }
});

const W = (id, kind, start, end, o1 = 3600, o2 = o1) => ({ id, kind, start_s: start, end_s: end, utc_offset_start_s: o1, utc_offset_end_s: o2 });

test("list states: empty, stale (older than 36 h), partial (missing scope), timezone, ok", () => {
  const now = 2_000_000_000;
  assert.equal(cand.listState({ windows: [], newest_end_s: null, missing: [] }, now), "empty");
  assert.equal(cand.listState({ windows: [W("n1", "sleep", now - 50 * 3600, now - 40 * 3600)], newest_end_s: now - 40 * 3600, missing: [] }, now), "stale_all");
  assert.equal(cand.listState({ windows: [W("w1", "workout", now - 7200, now - 3600)], newest_end_s: now - 3600, missing: ["sleep"] }, now), "partial");
  assert.equal(cand.listState({ windows: [W("n1", "sleep", now - 30000, now - 3600, 3600, 7200)], newest_end_s: now - 3600, missing: [] }, now), "timezone");
  assert.equal(cand.listState({ windows: [W("n1", "sleep", now - 30000, now - 3600)], newest_end_s: now - 3600, missing: [] }, now), "ok");
});

test("windowListToPicker: newest first, Night/Workout numbering, no zone, coverage unknown until read", () => {
  const now = 2_000_000_000;
  const list = { windows: [W("n1", "sleep", now - 90000, now - 63000), W("w1", "workout", now - 30000, now - 27300), W("n2", "sleep", now - 30000 - 86400, now - 3000 - 86400)], newest_end_s: now - 27300, missing: [] };
  const p = cand.windowListToPicker(list, "Mock", now);
  assert.equal(p.source_class, "connect");
  assert.equal(p.source_line, "Mock · read in this browser");
  assert.deepEqual(p.candidates.map((c) => [c.id, c.title]), [["w1", "Workout 1"], ["n1", "Night 1"], ["n2", "Night 2"]]);
  for (const c of p.candidates) {
    assert.equal(c.zone, null, "the provider's zone name (location) is never passed on");
    assert.ok(Number.isNaN(c.coverage));
    assert.equal(c.coverage_band, null);
    assert.equal(c.quality, "unread", "nothing is said about a signal that was not read");
  }
  assert.deepEqual(cand.windowListToPicker({ ...list, missing: ["exercise"] }, "Mock", now).missing, ["exercise"]);
  const seg = loadModule("client/make/window-segment.ts", "segment-72");
  return seg.then((s) => assert.equal(s.coverageWords(Number.NaN, 0), "Coverage is known once the window is read"));
});

test("timeSeriesToSeries: offsets per sample follow offset_changes; source_class connect", () => {
  const t0 = 1_900_000_000;
  const sig = { schema_version: 1, shape: "time_series", kind: "heart_rate", unit: "count/min", source_class: "connect", time: { utc_offset_s: 3600, offset_changes: [{ t: t0 + 120, utc_offset_s: 7200 }] }, samples: Array.from({ length: 10 }, (_, i) => ({ t: t0 + i * 60, v: 60 + i })) };
  const s = cand.timeSeriesToSeries(sig, "Europe/Zurich");
  assert.equal(s.source_class, "connect");
  assert.equal(s.t.length, 10);
  assert.deepEqual([...s.offset_s], [3600, 3600, 7200, 7200, 7200, 7200, 7200, 7200, 7200, 7200]);
  assert.equal(s.zone_source, "file");
});

test("mock adapter: error mapping, partial grants drop windows, zone never passed on, token only in the header", async () => {
  const calls = [];
  const mkFetch = (status, body) => async (url, init) => { calls.push([url, init.headers.authorization, init.credentials]); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); };
  const base = "https://api.generatedart.com/v1/connect/mock/provider";
  for (const [status, code] of [[401, "reauth"], [400, "no_device"], [429, "rate_limited"], [500, "provider_error"]]) {
    const a = mock.createMockAdapter({ apiBase: base, fetch: mkFetch(status, {}) });
    await assert.rejects(a.listWindows("tok"), (e) => e.code === code);
  }
  const ws = [{ id: "n1", kind: "sleep", start: 100, end: 200, utc_offset_s: 3600, zone: "Europe/Zurich" }, { id: "w1", kind: "workout", start: 300, end: 400, utc_offset_s: 3600, zone: "Europe/Zurich", offset_changes: [{ t: 350, utc_offset_s: 7200 }] }];
  const a = mock.createMockAdapter({ apiBase: base, data: "timezone", granted: ["heart_rate", "activity"], fetch: mkFetch(200, { windows: ws }) });
  const list = await a.listWindows("tok");
  assert.deepEqual(list.missing, ["sleep"]);
  assert.deepEqual(list.windows.map((w) => [w.id, w.utc_offset_start_s, w.utc_offset_end_s]), [["w1", 3600, 7200]]);
  assert.ok(!JSON.stringify(list).includes("Zurich"));
  assert.deepEqual(calls.at(-1), [`${base}/windows?data=timezone`, "Bearer tok", "omit"]);
});

test("partial grant words follow the state table", () => {
  assert.match(panel.partialWords(["sleep"]), /^Workouts only/);
  assert.match(panel.partialWords(["activity"]), /^Nights only/);
  assert.match(panel.partialWords(["health_metrics"]), /^Sleep stages only/);
});

test("the connect statement comes from the shell's data-copy-connect (REL-202), never from client code", () => {
  const doc = { querySelector: (sel) => (sel === "[data-copy-connect]" ? { dataset: { copyConnect: "STATEMENT FROM GA_COPY" } } : null) };
  assert.equal(panel.connectStatement(doc), "STATEMENT FROM GA_COPY");
  assert.equal(panel.connectStatement(doc, "override"), "override");
  assert.equal(panel.connectStatement(null), "");
  assert.equal(panel.LEAVING_SENTENCE, undefined);
});
