// REL-204 (#71): Google Health browser adapter and v4 → schema v1 mapping, against fixtures
// generated from the seeded synthetic generator and validated against the pinned subset of
// Google's v4 discovery document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleClient } from "./helpers/bundle-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fx = join(here, "fixtures", "google-health");
const load = (f) => JSON.parse(readFileSync(join(fx, f), "utf8"));
const disc = load("discovery-v4.subset.json");

const M = await bundleClient({
  "client/connect/mapV1": ["parseOffset", "parseTime", "sleepToStages", "rollupsToHeartRate", "rollupWindowSeconds", "stagesUsable"],
  "client/connect/googleHealth": ["createGoogleHealthAdapter", "READ_BUDGET", "LIST_PAGES"],
  "client/connect/adapter": ["ConnectError"],
});

// ---- a small validator for discovery-document schemas ----
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
function validate(value, schema, path = "$") {
  const errs = [];
  const s = schema.$ref ? disc.schemas[schema.$ref] : schema;
  if (!s) return [`${path}: unknown schema ${schema.$ref}`];
  const type = s.type ?? (s.properties ? "object" : undefined);
  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: expected object`];
    for (const [k, v] of Object.entries(value)) {
      const p = s.properties?.[k];
      if (!p) { errs.push(`${path}.${k}: not in ${schema.$ref ?? "schema"}`); continue; }
      errs.push(...validate(v, p, `${path}.${k}`));
    }
  } else if (type === "array") {
    if (!Array.isArray(value)) return [`${path}: expected array`];
    value.forEach((v, i) => errs.push(...validate(v, s.items, `${path}[${i}]`)));
  } else if (type === "string") {
    if (typeof value !== "string") return [`${path}: expected string`];
    if (s.enum && !s.enum.includes(value)) errs.push(`${path}: ${value} not in enum`);
    if (s.format === "google-datetime" && !RFC3339.test(value)) errs.push(`${path}: not RFC 3339`);
    if (s.format === "google-duration" && !/^-?\d+(\.\d+)?s$/.test(value)) errs.push(`${path}: not a duration`);
    if (s.format === "int64" && !/^-?\d+$/.test(value)) errs.push(`${path}: not int64`);
  } else if (type === "integer") {
    if (!Number.isInteger(value)) errs.push(`${path}: expected integer`);
  } else if (type === "number") {
    if (typeof value !== "number") errs.push(`${path}: expected number`);
  } else if (type === "boolean") {
    if (typeof value !== "boolean") errs.push(`${path}: expected boolean`);
  }
  return errs;
}

test("fixtures: every file validates against the pinned v4 discovery schemas and is reproduced by the seeded generator", () => {
  assert.equal(disc.revision, "20261207");
  const kinds = { "sleep-list.json": "ListDataPointsResponse", "exercise-list.json": "ListDataPointsResponse" };
  for (const f of readdirSync(fx)) {
    if (f === "discovery-v4.subset.json" || f === "MANIFEST.json") continue;
    const body = load(f);
    if (f.startsWith("error-")) { assert.ok(Number.isInteger(body.error.code) && typeof body.error.status === "string", f); continue; }
    const ref = kinds[f] ?? (f.startsWith("hr-rollup") ? "RollUpDataPointsResponse" : null);
    assert.ok(ref, `no schema mapped for ${f}`);
    assert.deepEqual(validate(body, { $ref: ref }), [], f);
  }
  // The validator itself rejects what Google does not define.
  assert.ok(validate({ dataPoints: [{ bogus: 1 }] }, { $ref: "ListDataPointsResponse" }).length > 0);
  assert.ok(validate({ dataPoints: [{ sleep: { type: "NAPPING" } }] }, { $ref: "ListDataPointsResponse" }).some((e) => e.includes("enum")));
  assert.ok(validate({ rollupDataPoints: [{ startTime: "yesterday" }] }, { $ref: "RollUpDataPointsResponse" }).some((e) => e.includes("RFC 3339")));
  execFileSync(process.execPath, [join(here, "..", "scripts", "gen_google_health_fixtures.mjs"), "--check"], { stdio: "pipe" });
  // The location scope exists in the API; the adapter's scopes never include it (server side, #70).
  assert.ok(disc.scopes.some((s) => s.endsWith("googlehealth.location.readonly")));
});

test("mapping: STAGES → four states, CLASSIC → three, rejected stages → heart rate only", () => {
  const sleeps = load("sleep-list.json").dataPoints.map((d) => d.sleep);
  const byType = (t, status = "SUCCEEDED") => sleeps.find((s) => s.type === t && s.metadata.stagesStatus === status);
  const stages = M.sleepToStages(byType("STAGES"));
  assert.equal(stages.kind, "sleep_stage");
  assert.equal(stages.source_class, "connect");
  assert.deepEqual([...new Set(stages.intervals.map((i) => i.state))].sort(), ["awake", "deep", "light", "rem"]);
  const classic = M.sleepToStages(byType("CLASSIC"));
  assert.deepEqual([...new Set(classic.intervals.map((i) => i.state))].sort(), ["asleep", "awake", "restless"]);
  assert.equal(M.stagesUsable(byType("STAGES", "REJECTED_COVERAGE")), false);
  assert.equal(stages.time.zone, undefined, "no zone: the API gives civil time and an offset only");
});

test("mapping: newest-first, overlapping pages → ascending, no duplicate; gaps stay gaps; offsets parsed", () => {
  const sleeps = load("sleep-list.json").dataPoints.map((d) => d.sleep);
  const n1 = sleeps.at(-1);
  const p1 = load("hr-rollup-night1-page1.json").rollupDataPoints;
  const p2 = load("hr-rollup-night1-page2.json").rollupDataPoints;
  const hr = M.rollupsToHeartRate([p1, p2], n1.interval, "heart_rate", n1.stages);
  const ts = hr.samples.map((s) => s.t);
  assert.ok(ts.every((t, i) => i === 0 || t > ts[i - 1]), "ascending, unique");
  const withValue = new Set([...p1, ...p2].filter((r) => r.heartRate).map((r) => r.startTime)).size;
  assert.equal(hr.samples.length, withValue);
  const gap = ts.findIndex((t, i) => i > 0 && t - ts[i - 1] > 1800);
  assert.ok(gap > 0, "the empty roll-up windows are a gap");
  assert.equal(hr.unit, "count/min");
  assert.equal(M.parseOffset("-14400s"), -14400);
  assert.equal(M.parseOffset("3600s"), 3600);
  assert.throws(() => M.parseOffset("+01:00"));
  assert.equal(M.rollupWindowSeconds(8 * 3600), 24);
  assert.equal(M.rollupWindowSeconds(30 * 60), 5);
  assert.equal(M.rollupWindowSeconds(30 * 3600), 60);
});

test("mapping: a night that crosses the DST change records both offsets", () => {
  const night = load("sleep-list.json").dataPoints[0].sleep;
  assert.notEqual(night.interval.startUtcOffset, night.interval.endUtcOffset);
  const hr = M.rollupsToHeartRate([load("hr-rollup-dst-page1.json").rollupDataPoints, load("hr-rollup-dst-page2.json").rollupDataPoints], night.interval, "heart_rate", night.stages);
  assert.equal(hr.time.utc_offset_s, 3600);
  assert.deepEqual(hr.time.offset_changes.map((c) => c.utc_offset_s), [7200]);
  const st = M.sleepToStages(night);
  assert.equal(st.time.offset_changes[0].utc_offset_s, 7200);
  assert.ok(st.time.offset_changes[0].t > st.intervals[0].start && st.time.offset_changes[0].t < st.intervals.at(-1).end);
});

// ---- adapter against a stub of health.googleapis.com ----
const BASE = "https://health.googleapis.com/v4";
function stub(routes) {
  const log = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method ?? "GET"} ${u.pathname}`;
    log.push({ key, url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const h = routes[key];
    const r = typeof h === "function" ? h(log.filter((x) => x.key === key).length, JSON.parse(init.body ?? "null"), String(url)) : h;
    if (!r) return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fetchFn, log };
}
const ok = (f) => ({ body: load(f) });
const NOW = Date.UTC(2027, 2, 30) / 1000;
const LIST = { "GET /v4/users/me/dataTypes/sleep/dataPoints": ok("sleep-list.json"), "GET /v4/users/me/dataTypes/exercise/dataPoints": ok("exercise-list.json") };

test("adapter (#71 items 21-22): night and workout lists follow nextPageToken across page boundaries, same filter, bounded pages", async () => {
  const sl = load("sleep-list.json").dataPoints;
  const ex = load("exercise-list.json").dataPoints;
  const split = (all, k) => (n, _b, url) => {
    const tok = new URL(url).searchParams.get("pageToken");
    return tok === null ? { body: { dataPoints: all.slice(0, k), nextPageToken: "syn-2" } } : { body: { dataPoints: all.slice(k) } };
  };
  const { fetchFn, log } = stub({
    "GET /v4/users/me/dataTypes/sleep/dataPoints": split(sl, 2),
    "GET /v4/users/me/dataTypes/exercise/dataPoints": split(ex, 1),
  });
  const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: fetchFn, now: () => NOW, sleep: async () => {} });
  const list = await a.listWindows("TOKEN-1");
  assert.deepEqual(list.windows.map((w) => w.id), ["n1", "w1", "n2", "n3", "w2", "n4"], "same windows as the one-page list");
  for (const type of ["sleep", "exercise"]) {
    const calls = log.filter((l) => l.key.includes(`/${type}/`)).map((l) => new URL(l.url).searchParams);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].get("pageToken"), "syn-2");
    assert.equal(calls[1].get("filter"), calls[0].get("filter"), "every other field unchanged on the next page");
    assert.equal(calls[1].get("pageSize"), "25");
  }

  // A provider that never stops paging: the list stops at LIST_PAGES per type and still returns.
  const endless = stub({
    "GET /v4/users/me/dataTypes/sleep/dataPoints": () => ({ body: { dataPoints: [], nextPageToken: "again" } }),
    "GET /v4/users/me/dataTypes/exercise/dataPoints": () => ({ body: { dataPoints: [], nextPageToken: "again" } }),
  });
  const b = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: endless.fetchFn, now: () => NOW, sleep: async () => {} });
  const empty = await b.listWindows("TOKEN-1");
  assert.deepEqual(empty.windows, []);
  assert.equal(endless.log.length, 2 * M.LIST_PAGES);
});

test("adapter: lists nights and workouts ascending with index ids; reads one night with roll-ups only, within budget", async () => {
  const { fetchFn, log } = stub({
    ...LIST,
    "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": (n, body) => (body.pageToken ? ok("hr-rollup-night1-page2.json") : ok("hr-rollup-night1-page1.json")),
  });
  const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: fetchFn, now: () => NOW, sleep: async () => {} });
  const list = await a.listWindows("TOKEN-1");
  assert.deepEqual(list.windows.map((w) => w.id), ["n1", "w1", "n2", "n3", "w2", "n4"]);
  assert.deepEqual(list.missing, []);
  assert.equal(list.windows.find((w) => w.id === "n3").stages_usable, false);
  const q = new URL(log[0].url).searchParams;
  assert.equal(q.get("pageSize"), "25");
  assert.match(q.get("filter"), /^sleep\.interval\.civil_end_time >= "\d{4}-\d{2}-\d{2}"$/);
  assert.match(new URL(log[1].url).searchParams.get("filter"), /^exercise\.interval\.civil_start_time >= /);

  const read = await a.readWindow("TOKEN-1", list.windows[0]);
  assert.ok(read.requests <= 6);
  assert.equal(read.requests, 2);
  assert.ok(read.stages);
  assert.ok(read.heart_rate.samples.length > 100);
  const rollups = log.filter((l) => l.key.endsWith(":rollUp"));
  assert.equal(rollups.length, 2);
  assert.equal(rollups[0].body.windowSize, "24s");
  assert.equal(rollups[1].body.pageToken, "synthetic-page-2");
  for (const r of rollups) assert.deepEqual(validate(r.body, { $ref: "RollUpDataPointsRequest" }), []);
  assert.ok(log.every((l) => l.url.startsWith(BASE + "/users/me/dataTypes/")), "only the provider is called");
  assert.ok(!log.some((l) => /heart-rate\/dataPoints($|\?)/.test(l.url) && l.key.startsWith("GET")), "no raw heart-rate list");
  assert.ok(!log.some((l) => /exportExerciseTcx|identity|subscribers/.test(l.url)));
  assert.ok(log.every((l) => l.headers.authorization === "Bearer TOKEN-1"));
});

test("adapter: a night with rejected stages reads as heart rate only with a flag", async () => {
  const { fetchFn } = stub({ ...LIST, "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": ok("hr-rollup-night1-page2.json") });
  const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: fetchFn, now: () => NOW, sleep: async () => {} });
  const list = await a.listWindows("T");
  const r = await a.readWindow("T", list.windows.find((w) => w.id === "n3"));
  assert.equal(r.stages, null);
  assert.deepEqual(r.flags, ["stages_unavailable"]);
});

test("adapter errors: 401 → reauth, token dropped, not retried; 400 FAILED_PRECONDITION → no_device; 403 on sleep → partial", async () => {
  let reauth = 0;
  const s401 = stub({ ...LIST, "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": { status: 401, body: load("error-401.json") } });
  const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s401.fetchFn, now: () => NOW, sleep: async () => {}, onReauth: () => reauth++ });
  const list = await a.listWindows("T");
  await assert.rejects(a.readWindow("T", list.windows[0]), (e) => e.code === "reauth");
  assert.equal(reauth, 1);
  assert.equal(s401.log.filter((l) => l.key.endsWith(":rollUp")).length, 1, "the failed call is not retried");
  assert.ok(!s401.log.some((l) => JSON.stringify(l.body ?? "").includes("refresh_token")));
  await assert.rejects(a.readWindow("T", list.windows[0]), (e) => e.code === "provider_error", "what was read is gone after a 401");

  const s400 = stub({ "GET /v4/users/me/dataTypes/sleep/dataPoints": { status: 400, body: load("error-400-not-linked.json") } });
  await assert.rejects(M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s400.fetchFn, now: () => NOW }).listWindows("T"), (e) => e.code === "no_device");

  const s403 = stub({ "GET /v4/users/me/dataTypes/sleep/dataPoints": { status: 403, body: load("error-403.json") }, "GET /v4/users/me/dataTypes/exercise/dataPoints": ok("exercise-list.json") });
  const partial = await M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s403.fetchFn, now: () => NOW }).listWindows("T");
  assert.deepEqual(partial.missing, ["sleep"]);
  assert.deepEqual(partial.windows.map((w) => w.kind), ["workout", "workout"]);

  const both = stub({ "GET /v4/users/me/dataTypes/sleep/dataPoints": { status: 403, body: load("error-403.json") }, "GET /v4/users/me/dataTypes/exercise/dataPoints": { status: 403, body: load("error-403.json") } });
  await assert.rejects(M.createGoogleHealthAdapter({ apiBase: BASE, fetch: both.fetchFn, now: () => NOW }).listWindows("T"), (e) => e.code === "scope_missing");
});

test("adapter: 429 is retried at most 3 times with growing backoff, then rate_limited", async () => {
  const waits = [];
  const s = stub({ ...LIST, "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": { status: 429, body: load("error-429.json") } });
  const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s.fetchFn, now: () => NOW, sleep: async (ms) => { waits.push(ms); } });
  const list = await a.listWindows("T");
  await assert.rejects(a.readWindow("T", list.windows[1]), (e) => e.code === "rate_limited");
  assert.equal(s.log.filter((l) => l.key.endsWith(":rollUp")).length, 4);
  assert.deepEqual(waits, [500, 1000, 2000]);

  // A 429 then success is fine and stays within the 6-request budget.
  const s2 = stub({ ...LIST, "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": (n) => (n === 1 ? { status: 429, body: load("error-429.json") } : ok("hr-rollup-workout1.json")) });
  const b = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: s2.fetchFn, now: () => NOW, sleep: async () => {} });
  const l2 = await b.listWindows("T");
  const r = await b.readWindow("T", l2.windows.find((w) => w.id === "w1"));
  assert.equal(r.requests, 2);
  assert.equal(r.heart_rate.kind, "workout_heart_rate");
  assert.equal(r.stages, null);
  assert.deepEqual(r.flags, []);
});

test("adapter: the token stays in memory — no storage API is touched", async () => {
  const touched = [];
  const trap = new Proxy({}, { get: (_, k) => { touched.push(String(k)); return () => null; } });
  const g = globalThis;
  const saved = { localStorage: g.localStorage, sessionStorage: g.sessionStorage, indexedDB: g.indexedDB };
  Object.assign(g, { localStorage: trap, sessionStorage: trap, indexedDB: trap });
  try {
    const { fetchFn } = stub({ ...LIST, "POST /v4/users/me/dataTypes/heart-rate/dataPoints:rollUp": ok("hr-rollup-workout1.json") });
    const a = M.createGoogleHealthAdapter({ apiBase: BASE, fetch: fetchFn, now: () => NOW, sleep: async () => {} });
    const l = await a.listWindows("SECRET-TOKEN");
    await a.readWindow("SECRET-TOKEN", l.windows.find((w) => w.id === "w1"));
  } finally {
    Object.assign(g, saved);
  }
  assert.deepEqual(touched, []);
});
