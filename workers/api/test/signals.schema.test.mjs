// SignalV1 (REL-301, #34): versioned parsing, canonical form, quality,
// window summary, and the two defects in shapes.ts / features.ts.
//
// Every fixture comes from test/fixtures/signals/generate.mjs (seeded,
// no recorded data). TypeScript is bundled with esbuild, as in
// signals.core.test.mjs.

import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  T0,
  shuffled,
  envelope,
  heartRateSeries,
  withDuplicateTimestamps,
  sleepNight,
  pointEvents,
  categoricalBuckets,
  spatialTrace,
  largeSeries,
} from "./fixtures/signals/generate.mjs";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const tmp = mkdtempSync(join(tmpdir(), "ga-signal-schema-"));
const outFile = join(tmp, "schema.mjs");
const entry = join(tmp, "entry.ts");

writeFileSync(
  entry,
  `export * from ${JSON.stringify(join(srcDir, "signals", "schema"))};
export { signalWindow, parseSignal } from ${JSON.stringify(join(srcDir, "signals", "shapes"))};
export { extractFeatures } from ${JSON.stringify(join(srcDir, "signals", "features"))};
`,
);

await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  outfile: outFile,
});

const S = await import(pathToFileURL(outFile).href);
const {
  SCHEMA_VERSION,
  SignalError,
  parseSignalV1,
  canonicalise,
  quality,
  windowSummary,
  signalWindow,
  parseSignal,
  extractFeatures,
} = S;

const IMPORT = { path: "import" };
const CONNECT = { path: "connect" };

/** Assert `fn` throws a SignalError with `code`. */
function throwsCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof SignalError, `expected SignalError, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

// ---- version and constants ---------------------------------------------

test("SCHEMA_VERSION is 1 and the v1 constants are exported", () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.equal(S.GAP_FACTOR, 3);
  assert.equal(S.MIN_GAP_S, 60);
  assert.deepEqual(
    S.COVERAGE_BANDS.map((b) => [b.band, b.min_bp]),
    [["full", 9500], ["most", 7500], ["partial", 4000], ["sparse", 0]],
  );
  const bands = S.DURATION_BANDS.map((b) => b.band);
  assert.equal(bands[0], "<15 min");
  assert.equal(bands[1], "15–60 min");
  assert.ok(bands.includes("7–8 h"));
  assert.ok(bands.includes("23–24 h"));
  assert.deepEqual(bands.slice(-3), ["1–3 d", "3–14 d", ">14 d"]);
  assert.equal(bands.length, 2 + 23 + 3);
});

test("every fixture shape parses on the import path", () => {
  for (const f of [heartRateSeries(), sleepNight(), pointEvents(), categoricalBuckets()]) {
    const s = parseSignalV1(f, IMPORT);
    assert.equal(s.schema_version, 1);
    assert.equal(s.shape, f.shape);
  }
});

// ---- acceptance: version and timestamps --------------------------------

test("rejects missing schema_version, version 2 and millisecond timestamps", () => {
  const hr = heartRateSeries({ count: 10 });
  const { schema_version, ...noVersion } = hr;
  throwsCode(() => parseSignalV1(noVersion, IMPORT), "schema_version_required");
  throwsCode(() => parseSignalV1({ ...hr, schema_version: 2 }, IMPORT), "schema_version_unsupported");
  throwsCode(() => parseSignalV1({ ...hr, schema_version: "1" }, IMPORT), "schema_version_unsupported");

  const ms = { ...hr, samples: hr.samples.map((s) => ({ t: s.t * 1000, v: s.v })) };
  throwsCode(() => parseSignalV1(ms, IMPORT), "timestamp_in_milliseconds");
  const night = sleepNight({ count: 3 });
  const msNight = { ...night, intervals: night.intervals.map((i) => ({ ...i, start: i.start * 1000, end: i.end * 1000 })) };
  throwsCode(() => parseSignalV1(msNight, IMPORT), "timestamp_in_milliseconds");
  const ev = pointEvents({ count: 3 });
  throwsCode(
    () => parseSignalV1({ ...ev, events: [{ t: ev.events[0].t * 1000 }] }, IMPORT),
    "timestamp_in_milliseconds",
  );
  // A non-millisecond bad timestamp keeps the generic code.
  throwsCode(() => parseSignalV1({ ...hr, samples: [{ t: -5, v: 60 }] }, IMPORT), "invalid_sample");
  throwsCode(() => parseSignalV1({ ...hr, samples: [{ t: 1e20, v: 60 }] }, IMPORT), "invalid_sample");
});

test("shapes.ts parseSignal also reports timestamp_in_milliseconds", () => {
  const hr = heartRateSeries({ count: 3 });
  assert.throws(
    () => parseSignal({ shape: "time_series", kind: "heart_rate", samples: [{ t: hr.samples[0].t * 1000, v: 60 }] }),
    (err) => err.code === "timestamp_in_milliseconds" && /unix seconds/.test(err.message),
  );
});

// ---- acceptance: path restrictions -----------------------------------------

test("connect path rejects point_events, categorical, spatial_trace and non-connect kinds", () => {
  throwsCode(
    () => parseSignalV1({ ...pointEvents(), kind: "heart_rate", source_class: "connect" }, CONNECT),
    "shape_not_allowed_for_connect",
  );
  throwsCode(
    () => parseSignalV1({ ...categoricalBuckets(), kind: "heart_rate", source_class: "connect" }, CONNECT),
    "shape_not_allowed_for_connect",
  );
  throwsCode(
    () => parseSignalV1({ ...spatialTrace(), source_class: "connect" }, CONNECT),
    "shape_not_supported",
  );
  throwsCode(
    () => parseSignalV1(heartRateSeries({ kind: "respiration", unit: "brpm", source_class: "connect" }), CONNECT),
    "kind_not_allowed_for_connect",
  );
  // A connect kind on the wrong shape is refused too.
  throwsCode(
    () => parseSignalV1(heartRateSeries({ kind: "sleep_stage", source_class: "connect" }), CONNECT),
    "kind_not_allowed_for_connect",
  );
  // The three connect kinds pass.
  for (const kind of ["heart_rate", "workout_heart_rate"]) {
    assert.equal(parseSignalV1(heartRateSeries({ kind, source_class: "connect" }), CONNECT).kind, kind);
  }
  assert.equal(parseSignalV1(sleepNight({ source_class: "connect" }), CONNECT).kind, "sleep_stage");
});

test("import path rejects spatial_trace with shape_not_supported but accepts other kinds", () => {
  throwsCode(() => parseSignalV1(spatialTrace(), IMPORT), "shape_not_supported");
  throwsCode(() => parseSignalV1({ ...heartRateSeries(), shape: "spectrogram" }, IMPORT), "shape_not_supported");
  assert.equal(parseSignalV1(heartRateSeries({ kind: "respiration", unit: "brpm" }), IMPORT).kind, "respiration");
  assert.equal(parseSignalV1(pointEvents(), IMPORT).shape, "point_events");
  assert.equal(parseSignalV1(categoricalBuckets(), IMPORT).shape, "categorical");
});

test("source_class must match the path", () => {
  throwsCode(() => parseSignalV1(heartRateSeries({ source_class: "import" }), CONNECT), "invalid_signal");
  throwsCode(() => parseSignalV1(heartRateSeries({ source_class: "connect" }), IMPORT), "invalid_signal");
  assert.equal(parseSignalV1(heartRateSeries({ source_class: "sample" }), IMPORT).source_class, "sample");
});

test("parse drops unknown fields, including coordinates", () => {
  const hr = heartRateSeries({ count: 5 });
  const dirty = { ...hr, device_id: "abc", samples: hr.samples.map((s) => ({ ...s, lat: 1, lon: 2 })) };
  const s = parseSignalV1(dirty, IMPORT);
  assert.ok(!("device_id" in s));
  for (const x of s.samples) assert.deepEqual(Object.keys(x), ["t", "v"]);
});

// ---- units ---------------------------------------------------------------

test("time_series requires a unit of at most 32 chars", () => {
  const hr = heartRateSeries({ count: 5 });
  const { unit, ...noUnit } = hr;
  throwsCode(() => parseSignalV1(noUnit, IMPORT), "unit_required");
  throwsCode(() => parseSignalV1({ ...hr, unit: "  " }, IMPORT), "unit_required");
  throwsCode(() => parseSignalV1({ ...hr, unit: "x".repeat(33) }, IMPORT), "unit_required");
  throwsCode(() => parseSignalV1({ ...hr, unit: 5 }, IMPORT), "unit_required");
  assert.equal(parseSignalV1({ ...hr, unit: "x".repeat(32) }, IMPORT).unit, "x".repeat(32));
});

// ---- acceptance: duplicates ----------------------------------------------

test("50 duplicated timestamps shuffled three ways canonicalise identically", () => {
  const base = withDuplicateTimestamps(heartRateSeries({ count: 500, seed: 21 }), { duplicates: 50, seed: 4 });
  assert.equal(base.samples.length, 550);
  const outs = [101, 202, 303].map((seed) =>
    canonicalise(parseSignalV1({ ...base, samples: shuffled(base.samples, seed) }, IMPORT)),
  );
  // The three inputs really are in different orders.
  assert.notDeepEqual(
    shuffled(base.samples, 101).map((s) => s.t),
    shuffled(base.samples, 202).map((s) => s.t),
  );
  const json = outs.map((o) => JSON.stringify(o));
  assert.equal(json[0], json[1]);
  assert.equal(json[1], json[2]);
  const c = outs[0];
  assert.equal(c.samples.length, 500);
  for (let i = 1; i < c.samples.length; i++) assert.ok(c.samples[i].t > c.samples[i - 1].t, `not strictly increasing at ${i}`);
  assert.equal(c.canonical.duplicate_count, 50);
  assert.equal(quality(c).duplicate_count, 50);
  // Idempotent, and the counts survive a second pass.
  assert.equal(JSON.stringify(canonicalise(c)), json[0]);
});

test("equal timestamps collapse to their mean", () => {
  const s = parseSignalV1(
    { ...envelope({ shape: "time_series", kind: "heart_rate" }), unit: "bpm", samples: [{ t: T0, v: 60 }, { t: T0, v: 70 }, { t: T0 + 60, v: 65 }] },
    IMPORT,
  );
  assert.deepEqual(canonicalise(s).samples, [{ t: T0, v: 65 }, { t: T0 + 60, v: 65 }]);
});

// ---- overlapping and identical intervals ---------------------------------

test("identical intervals are removed and overlaps clipped so the later start wins", () => {
  const night = {
    ...envelope({ shape: "interval_series", kind: "sleep_stage" }),
    intervals: [
      { start: T0, end: T0 + 1800, state: "light" },
      { start: T0, end: T0 + 1800, state: "light" }, // identical
      { start: T0 + 1200, end: T0 + 3600, state: "deep" }, // overlaps the first
      { start: T0 + 3600, end: T0 + 5400, state: "rem" },
      { start: T0 + 3600, end: T0 + 4000, state: "awake" }, // same start, shorter
    ],
  };
  const results = [1, 2, 3].map((seed) =>
    canonicalise(parseSignalV1({ ...night, intervals: shuffled(night.intervals, seed) }, IMPORT)),
  );
  for (const r of results) assert.deepEqual(r, results[0]);
  const c = results[0];
  assert.deepEqual(c.intervals, [
    { start: T0, end: T0 + 1200, state: "light" },
    { start: T0 + 1200, end: T0 + 3600, state: "deep" },
    { start: T0 + 3600, end: T0 + 5400, state: "rem" },
  ]);
  assert.equal(c.canonical.duplicate_count, 1);
  assert.equal(c.canonical.overlap_count, 2);
  for (let i = 1; i < c.intervals.length; i++) assert.ok(c.intervals[i].start >= c.intervals[i - 1].end);
  const q = quality(c);
  assert.equal(q.duplicate_count, 1);
  assert.equal(q.overlap_count, 2);
  assert.equal(q.coverage_bp, 10000);
  assert.equal(q.gap_count, 0);
});

test("sleep_stage states are restricted; single_state is flagged", () => {
  const night = sleepNight({ count: 4 });
  throwsCode(
    () => parseSignalV1({ ...night, intervals: [{ ...night.intervals[0], state: "dreaming" }] }, IMPORT),
    "invalid_interval",
  );
  const mono = parseSignalV1({ ...night, intervals: night.intervals.map((i) => ({ ...i, state: "deep" })) }, IMPORT);
  assert.ok(quality(mono).flags.includes("single_state"));
  throwsCode(
    () => parseSignalV1({ ...night, intervals: [{ start: T0 + 10, end: T0, state: "deep" }] }, IMPORT),
    "invalid_interval",
  );
});

// ---- acceptance: gaps and coverage ---------------------------------------

test("8 h at 60 s with a 2 h block removed: one gap, ~7500 bp, band most", () => {
  const from = 180; // remove samples 180..299: [T0 + 3 h, T0 + 5 h)
  const count = 120;
  const sig = parseSignalV1(heartRateSeries({ count: 480, intervalS: 60, removeBlock: { from, count }, seed: 8 }), IMPORT);
  assert.equal(sig.samples.length, 360);
  const q = quality(sig);
  const blockStart = T0 + from * 60;
  const blockEnd = T0 + (from + count) * 60;
  assert.equal(q.expected_interval_s, 60);
  assert.equal(q.gap_count, 1);
  assert.equal(q.gaps.length, 1);
  assert.ok(Math.abs(q.gaps[0].start - blockStart) <= 60, `gap start ${q.gaps[0].start - T0}`);
  assert.ok(Math.abs(q.gaps[0].end - blockEnd) <= 60, `gap end ${q.gaps[0].end - T0}`);
  assert.equal(q.longest_gap_s, q.gaps[0].end - q.gaps[0].start);
  assert.ok(Math.abs(q.coverage_bp - 7500) <= 50, `coverage ${q.coverage_bp}`);
  assert.equal(q.duplicate_count, 0);
  assert.deepEqual(q.flags, []);
  const w = windowSummary(sig);
  assert.equal(w.coverage_band, "most");
  assert.equal(w.duration_band, "7–8 h");
});

test("an unbroken series is full coverage with no gaps", () => {
  const q = quality(parseSignalV1(heartRateSeries({ count: 120 }), IMPORT));
  assert.equal(q.gap_count, 0);
  assert.equal(q.coverage_bp, 10000);
  assert.equal(windowSummary(parseSignalV1(heartRateSeries({ count: 120 }), IMPORT)).coverage_band, "full");
});

test("quality flags out_of_range and short_window", () => {
  const hr = heartRateSeries({ count: 10 });
  const bad = parseSignalV1({ ...hr, samples: [...hr.samples, { t: T0 + 3600, v: 400 }] }, IMPORT);
  assert.ok(quality(bad).flags.includes("out_of_range"));
  assert.ok(quality(parseSignalV1(hr, IMPORT)).flags.includes("short_window"));
  assert.ok(!quality(parseSignalV1(heartRateSeries({ count: 60 }), IMPORT)).flags.includes("short_window"));
});

test("duration and coverage band edges", () => {
  assert.equal(S.durationBand(0), "<15 min");
  assert.equal(S.durationBand(899), "<15 min");
  assert.equal(S.durationBand(900), "15–60 min");
  assert.equal(S.durationBand(3600), "1–2 h");
  assert.equal(S.durationBand(7.5 * 3600), "7–8 h");
  assert.equal(S.durationBand(24 * 3600 - 1), "23–24 h");
  assert.equal(S.durationBand(24 * 3600), "1–3 d");
  assert.equal(S.durationBand(3 * 86400), "3–14 d");
  assert.equal(S.durationBand(14 * 86400), ">14 d");
  assert.equal(S.coverageBand(10000), "full");
  assert.equal(S.coverageBand(9500), "full");
  assert.equal(S.coverageBand(9499), "most");
  assert.equal(S.coverageBand(7500), "most");
  assert.equal(S.coverageBand(4000), "partial");
  assert.equal(S.coverageBand(3999), "sparse");
  assert.equal(S.coverageBand(0), "sparse");
});

// ---- acceptance: time zones and offsets ------------------------------------

test("one offset change survives; out-of-range offsets are rejected", () => {
  // A DST-style change one hour after start, plus a no-op repeat that
  // canonicalisation drops.
  const change = { t: T0 + 3600, utc_offset_s: 3600 };
  const hr = heartRateSeries({
    count: 240,
    zone: "Europe/London",
    utc_offset_s: 0,
    offset_changes: [change],
  });
  const parsed = parseSignalV1(hr, IMPORT);
  assert.equal(parsed.time.offset_changes.length, 1);
  assert.equal(parsed.time.zone, "Europe/London");
  const c = canonicalise(
    parseSignalV1({ ...hr, time: { ...hr.time, offset_changes: [{ t: T0 + 7200, utc_offset_s: 3600 }, change] } }, IMPORT),
  );
  assert.deepEqual(c.time.offset_changes, [change]);

  throwsCode(() => parseSignalV1(heartRateSeries({ utc_offset_s: 60000 }), IMPORT), "invalid_offset");
  throwsCode(() => parseSignalV1(heartRateSeries({ utc_offset_s: -60000 }), IMPORT), "invalid_offset");
  throwsCode(() => parseSignalV1(heartRateSeries({ utc_offset_s: 1.5 }), IMPORT), "invalid_offset");
  throwsCode(
    () => parseSignalV1(heartRateSeries({ offset_changes: [{ t: T0, utc_offset_s: 60000 }] }), IMPORT),
    "invalid_offset",
  );
  throwsCode(
    () =>
      parseSignalV1(
        heartRateSeries({ offset_changes: [{ t: T0, utc_offset_s: 3600 }, { t: T0, utc_offset_s: 7200 }] }),
        IMPORT,
      ),
    "invalid_offset",
  );
  const { time, ...noTime } = heartRateSeries();
  throwsCode(() => parseSignalV1(noTime, IMPORT), "invalid_offset");
  // The extremes are inclusive.
  assert.equal(parseSignalV1(heartRateSeries({ utc_offset_s: 50400 }), IMPORT).time.utc_offset_s, 50400);
  assert.equal(parseSignalV1(heartRateSeries({ utc_offset_s: -50400 }), IMPORT).time.utc_offset_s, -50400);
  throwsCode(() => parseSignalV1(heartRateSeries({ zone: "not a zone!" }), IMPORT), "invalid_signal");
});

test("windowSummary leaks no zone, no t, no epoch value and no IANA string", () => {
  const zones = ["Europe/London", "America/Argentina/Buenos_Aires", "Asia/Kolkata", "Pacific/Chatham"];
  const fixtures = [];
  for (const zone of zones) {
    const tz = { zone, utc_offset_s: 19800, offset_changes: [{ t: T0 + 600, utc_offset_s: 20700 }] };
    fixtures.push(heartRateSeries({ ...tz }), sleepNight({ ...tz }), pointEvents({ ...tz }), categoricalBuckets({ ...tz }));
  }
  for (const f of fixtures) {
    const sig = parseSignalV1(f, IMPORT);
    const summary = windowSummary(sig);
    assert.deepEqual(Object.keys(summary).sort(), ["coverage_band", "duration_band", "kind", "source_class"]);
    const json = JSON.stringify(summary);
    assert.ok(!/"zone"/.test(json), json);
    assert.ok(!/"t"/.test(json), json);
    assert.ok(!/\b\d{9,}\b/.test(json), `epoch-like number in ${json}`);
    assert.ok(!/[A-Za-z]+\/[A-Za-z_]+/.test(json), `IANA-like string in ${json}`);
    for (const zone of zones) assert.ok(!json.includes(zone), json);
    assert.ok(!json.includes(String(T0).slice(0, 6)), json);
    assert.ok(!json.includes("19800") && !json.includes("20700"), json);
  }
});

test("categorical windowSummary has null bands; quality has null coverage", () => {
  const sig = parseSignalV1(categoricalBuckets(), IMPORT);
  assert.deepEqual(windowSummary(sig), { source_class: "import", kind: "genre", duration_band: null, coverage_band: null });
  const q = quality(sig);
  assert.equal(q.coverage_bp, null);
  assert.equal(q.expected_interval_s, null);
  assert.equal(q.gap_count, 0);
});

// ---- acceptance: categorical window --------------------------------------

test("signalWindow on a categorical signal returns null start and end", () => {
  const cat = categoricalBuckets({ count: 6 });
  const w = signalWindow(parseSignal({ shape: cat.shape, kind: cat.kind, buckets: cat.buckets }));
  assert.deepEqual(w, { start: null, end: null, sampleCount: 6 });
  // A SignalV1 categorical behaves the same.
  assert.deepEqual(signalWindow(parseSignalV1(cat, IMPORT)), { start: null, end: null, sampleCount: 6 });
  // Time-bearing shapes still return numbers.
  const hr = parseSignalV1(heartRateSeries({ count: 10 }), IMPORT);
  assert.deepEqual(signalWindow(hr), { start: T0, end: T0 + 540, sampleCount: 10 });
});

// ---- acceptance: large arrays ----------------------------------------------

test("extractFeatures and canonicalise handle 2,000,000 samples without RangeError", () => {
  const big = largeSeries({ count: 2_000_000 });
  // Shuffle a tail slice so canonicalise has real sorting to do without
  // paying for a full 2M shuffle.
  const tail = big.samples.splice(big.samples.length - 1000, 1000);
  for (const s of shuffled(tail, 99)) big.samples.push(s);
  assert.equal(big.samples.length, 2_000_000);

  const feats = Object.fromEntries(extractFeatures(big).map((f) => [f.name, f.value]));
  assert.equal(feats.count, 2_000_000);
  assert.equal(feats.window_seconds, 2_000_000 - 1);
  assert.ok(feats.min >= 60 && feats.max < 100 && feats.min < feats.max);

  const sig = parseSignalV1(big, IMPORT);
  const c = canonicalise(sig);
  assert.equal(c.samples.length, 2_000_000);
  assert.equal(c.canonical.duplicate_count, 0);
  assert.equal(c.samples[0].t, T0);
  assert.equal(c.samples[c.samples.length - 1].t, T0 + 2_000_000 - 1);
  const q = quality(c);
  assert.equal(q.coverage_bp, 10000);
  assert.equal(windowSummary(c).duration_band, ">14 d"); // 2,000,000 s is about 23 days
});
