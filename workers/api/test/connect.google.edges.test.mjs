// REL-204 (#71) edge cases with synthetic stand-ins only (S04 queue items 23-29): empty lists,
// a short workout, partial roll-ups read as incomplete, a service error offered as a retry,
// local midnight and DST for nights, and the exact fields the adapter hands on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { loadModule } from "./helpers/app.mjs";

const M = await bundleClient({
  "client/connect/googleHealth": ["createGoogleHealthAdapter"],
  "client/connect/adapter": ["ConnectError"],
});
const cand = await loadModule("client/connect/candidates.ts", "connect-candidates-71e");
const seg = await loadModule("client/make/window-segment.ts", "segment-71e");

const BASE = "https://health.googleapis.com/v4";
const NOW = Date.UTC(2027, 2, 30) / 1000;
const iso = (s) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
function stub(routes) {
  const log = [];
  const fetchFn = async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${new URL(url).pathname}`;
    log.push({ key, url: String(url), body: init.body ? JSON.parse(init.body) : null });
    const h = routes[key];
    const r = typeof h === "function" ? h(log.filter((x) => x.key === key).length, JSON.parse(init.body ?? "null")) : h;
    if (!r) return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fetchFn, log };
}
const interval = (start, end, off) => ({ startTime: iso(start), endTime: iso(end), startUtcOffset: `${off}s`, endUtcOffset: `${off}s` });
const adapter = (routes) => {
  const s = stub(routes);
  return { a: M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s.fetchFn, now: () => NOW, sleep: async () => {} }), log: s.log };
};
const rollups = (start, end, step, keep) => {
  const out = [];
  for (let t = start, i = 0; t < end; t += step, i++) out.push(keep(i) ? { startTime: iso(t), endTime: iso(t + step), heartRate: { beatsPerMinuteAvg: 60 + (i % 7), beatsPerMinuteMin: 55, beatsPerMinuteMax: 70 } } : { startTime: iso(t), endTime: iso(t + step) });
  return out;
};
const LIST = "GET /v4/users/me/dataTypes/sleep/dataPoints", XLIST = "GET /v4/users/me/dataTypes/exercise/dataPoints", ROLL = "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp";

test("item 23: an empty night (and workout) response is an empty list, not an error, and the picker says so", async () => {
  const { a } = adapter({ [LIST]: { body: {} }, [XLIST]: { body: { dataPoints: [] } } });
  const list = await a.listWindows("T");
  assert.deepEqual(list, { windows: [], newest_end_s: null, missing: [] });
  const p = cand.windowListToPicker(list, "Google Health", NOW);
  assert.equal(p.status, "empty");
  assert.deepEqual(p.candidates, []);
});

test("items 24-25: a 12-minute workout is read in 5 s roll-ups; missing aggregates stay gaps and read as incomplete coverage", async () => {
  const start = NOW - 86400, end = start + 12 * 60;
  const { a, log } = adapter({
    [LIST]: { body: {} },
    [XLIST]: { body: { dataPoints: [{ exercise: { interval: interval(start, end, 3600), exerciseType: "RUNNING" } }] } },
    // the second half of the workout has no heart-rate aggregate
    [ROLL]: () => ({ body: { rollupDataPoints: rollups(start, end, 5, (i) => i < 72) } }),
  });
  const list = await a.listWindows("T");
  assert.equal(list.windows.length, 1);
  assert.ok(list.windows[0].end_s - list.windows[0].start_s < 15 * 60, "shorter than SHORT_WINDOW_S");
  const read = await a.readWindow("T", list.windows[0]);
  assert.equal(log.at(-1).body.windowSize, "5s");
  assert.equal(read.heart_rate.kind, "workout_heart_rate");
  assert.equal(read.heart_rate.samples.length, 72, "buckets without an average are not invented");
  assert.equal(read.stages, null);
  assert.deepEqual(read.flags, []);
  const t = Float64Array.from([...read.heart_rate.samples.map((s) => s.t), end - 5]);
  // coverage over the whole requested window: the tail point marks where the window ends
  const cov = seg.coverageOf(t, 0, t.length);
  assert.ok(cov.gaps >= 1 && cov.coverage_bp < 7500, `incomplete coverage (${cov.coverage_bp} bp)`);
  assert.match(seg.coverageWords(cov.coverage_bp / 10000, cov.gapSeconds, cov.gaps), /^(Partial|Sparse) coverage/);
});

test("item 26: a 503 from the provider is provider_error after one request (no silent retry loop), and the same window reads on the next attempt", async () => {
  let fail = true;
  const start = NOW - 86400, end = start + 8 * 3600;
  const { a, log } = adapter({
    [LIST]: { body: { dataPoints: [{ sleep: { interval: interval(start, end, 0), type: "STAGES", stages: [] } }] } },
    [XLIST]: { body: {} },
    [ROLL]: () => (fail ? { status: 503, body: { error: { code: 503, status: "UNAVAILABLE" } } } : { body: { rollupDataPoints: rollups(start, end, 24, () => true) } }),
  });
  const list = await a.listWindows("T");
  await assert.rejects(a.readWindow("T", list.windows[0]), (e) => e instanceof M.ConnectError && e.code === "provider_error");
  assert.equal(log.filter((l) => l.key === ROLL).length, 1);
  fail = false;
  const again = await a.listWindows("T"); // Try again lists afresh: the raw responses were dropped
  const read = await a.readWindow("T", again.windows[0]);
  assert.equal(read.heart_rate.samples.length, 1200);
});

test("items 27-28: a night across local midnight is one window dated by its local start; a DST night keeps both offsets", async () => {
  // 22:30 to 06:30 at UTC-05:00 is 03:30Z to 11:30Z on the next UTC day
  const start = Date.UTC(2027, 2, 20, 3, 30) / 1000, end = start + 8 * 3600;
  const dstStart = Date.UTC(2027, 2, 28, 0, 0) / 1000, dstEnd = dstStart + 7 * 3600; // Europe: +01:00 → +02:00 at 01:00Z
  const { a } = adapter({
    [LIST]: { body: { dataPoints: [
      { sleep: { interval: interval(start, end, -18000), type: "STAGES" } },
      { sleep: { interval: { ...interval(dstStart, dstEnd, 3600), endUtcOffset: "7200s" }, type: "STAGES" } },
    ] } },
    [XLIST]: { body: {} },
  });
  const list = await a.listWindows("T");
  assert.deepEqual(list.windows.map((w) => [w.id, w.utc_offset_start_s, w.utc_offset_end_s]), [["n1", -18000, -18000], ["n2", 3600, 7200]]);
  const c = (id) => ({ id, title: "Night", timed: true, kind: "sleep", start_s: list.windows.find((w) => w.id === id).start_s, end_s: list.windows.find((w) => w.id === id).end_s, utc_offset_start_s: list.windows.find((w) => w.id === id).utc_offset_start_s, utc_offset_end_s: list.windows.find((w) => w.id === id).utc_offset_end_s, sample_count: 10, coverage: 1, coverage_band: "full", gap_seconds_total: 0, gap_count: 0, quality: "good", zone: null });
  const s1 = seg.summarise(c("n1"), "en-GB");
  assert.equal(s1.date, "Friday, 19 March 2027", "dated by the local evening it started, not the UTC day");
  assert.match(s1.timeRange, /^22:30 to 06:30/);
  const s2 = seg.summarise(c("n2"), "en-GB");
  assert.match(s2.timeRange, /^01:00 .*to 09:00 /, "start and end each in their own offset");
});

test("item 29: the adapter hands on exactly the documented fields, the same on every run", async () => {
  const run = async () => {
    const start = NOW - 86400, end = start + 3600;
    const { a } = adapter({
      [LIST]: { body: { dataPoints: [{ sleep: { interval: interval(start, end, 0), type: "STAGES", stages: [], metadata: { externalId: "x" } } }] } },
      [XLIST]: { body: { dataPoints: [{ exercise: { interval: interval(start - 7200, start - 3600, 0), exerciseType: "RUNNING", displayName: "Run", exerciseMetadata: { hasGps: true } } }] } },
      [ROLL]: () => ({ body: { rollupDataPoints: rollups(start, end, 5, () => true) } }),
    });
    const list = await a.listWindows("T");
    return { list, read: await a.readWindow("T", list.windows[1]) };
  };
  const one = await run(), two = await run();
  assert.deepEqual(one, two, "deterministic");
  assert.deepEqual(Object.keys(one.list).sort(), ["missing", "newest_end_s", "windows"]);
  assert.deepEqual(Object.keys(one.list.windows[0]).sort(), ["end_s", "id", "kind", "start_s", "utc_offset_end_s", "utc_offset_start_s"]);
  assert.deepEqual(Object.keys(one.list.windows[1]).sort(), ["end_s", "id", "kind", "sleep_type", "stages_usable", "start_s", "utc_offset_end_s", "utc_offset_start_s"]);
  assert.deepEqual(Object.keys(one.read).sort(), ["flags", "heart_rate", "requests", "stages"]);
  const flat = JSON.stringify(one);
  for (const leaked of ["externalId", "displayName", "hasGps", "RUNNING", "users/me"]) assert.ok(!flat.includes(leaked), `${leaked} is not handed on`);
});
