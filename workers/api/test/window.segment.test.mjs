// REL-206 (#50): segmentation, offsets, zones, coverage words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { hrRuns, T0 } from "./fixtures/import/generate.mjs";

const M = await bundleClient({
  "client/make/window-segment": ["fromColumns", "fromColumnsSliced", "segmentWindows", "prepareWindows", "segmentIntervals", "summarise", "coverageWords", "durationWords", "coverageOf"],
  "src/signals/schema": ["quality", "parseSignalV1", "coverageBand"],
});

function series(rows, { naive = false, zone = "Europe/Zurich" } = {}) {
  const n = rows.length;
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
  rows.forEach((x, i) => { t[i] = naive ? x.t + x.off : x.t; v[i] = x.hr; offset[i] = naive ? NaN : x.off; });
  return M.fromColumns({ t, v, offset, n, timed: true }, { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: zone });
}

const H = 3600;
const threeRuns = hrRuns([
  { start: T0 - 1 * H, seconds: 7 * H, every: 30 }, // night from 00:00 local (+1)
  { start: T0 + 10 * H, seconds: 50 * 60, every: 5 }, // short daytime run
  { start: T0 + 22 * H, seconds: 7.5 * H, every: 30 }, // next night
]);

test("three runs separated by two gaps give three items and Whole file", () => {
  const { candidates, dropped } = M.segmentWindows(series(threeRuns));
  assert.equal(dropped, 0);
  assert.deepEqual(candidates.map((c) => c.title), ["Night 1", "Segment 1", "Night 2", "Whole file"]);
  for (const c of candidates) {
    const s = M.summarise(c, "en-GB");
    assert.match(s.sentence, /\d{2}:\d{2} to \d{2}:\d{2}, UTC\+01:00/);
    assert.match(s.sentence, /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/);
    assert.match(s.sentence, /\d+ h|\d+ min/);
    assert.match(s.sentence, /coverage|complete|Sparse/i);
  }
  // ids are index-based, not data-derived
  assert.deepEqual(candidates.map((c) => c.id), ["w1", "w2", "w3", "w0"]);
});

test("runs with fewer than 8 samples are dropped and counted", () => {
  const rows = [...threeRuns, ...hrRuns([{ start: T0 + 40 * H, seconds: 5 * 30, every: 30 }])];
  const { candidates, dropped } = M.segmentWindows(series(rows));
  assert.equal(dropped, 1);
  assert.equal(candidates.length, 4);
});

test("a UTC offset change inside one run (+01:00 to +02:00) shows both offsets", () => {
  const change = T0 + 3 * H;
  const rows = hrRuns([{ start: T0, seconds: 6 * H, every: 60, offset: (t) => (t < change ? 3600 : 7200) }]);
  const [c] = M.segmentWindows(series(rows)).candidates;
  assert.equal(c.utc_offset_start_s, 3600);
  assert.equal(c.utc_offset_end_s, 7200);
  const s = M.summarise(c, "en-GB");
  assert.match(s.timeRange, /UTC\+01:00 to .* UTC\+02:00/);
  assert.match(s.zoneNote, /changes inside this window/);
});

test("no offset in the file: read in the device zone and said so", () => {
  const rows = hrRuns([{ start: T0, seconds: 2 * H, every: 60 }]);
  const s = series(rows, { naive: true, zone: "America/New_York" });
  assert.equal(s.zone_source, "device");
  const [c] = M.segmentWindows(s).candidates;
  const sum = M.summarise(c, "en-GB", "America/New_York");
  assert.match(sum.sentence, /Time zone not given in the file\. Shown in this device's time zone, America\/New_York\./);
  assert.match(sum.timeRange, /UTC−05:00, America\/New_York/);
});

test("coverage matches the REL-301 quality() rule and maps to words and bands", () => {
  const rows = hrRuns([{ start: T0, seconds: 8 * H, every: 60, hole: [T0 + 3 * H, T0 + 5 * H] }]);
  const s = series(rows);
  const mine = M.coverageOf(s.t, 0, s.t.length);
  const sig = M.parseSignalV1({ schema_version: 1, shape: "time_series", kind: "heart_rate", unit: "count/min", source_class: "import", time: { utc_offset_s: 3600 }, samples: rows.map((x) => ({ t: x.t, v: x.hr })) }, { path: "import" });
  assert.equal(mine.coverage_bp, M.quality(sig).coverage_bp);
  const table = [[1, "Full coverage"], [0.96, "Full coverage"], [0.9, "Mostly complete"], [0.6, "Partial coverage, 2 h missing"], [0.2, "Sparse: 2 h missing"]];
  for (const [cov, words] of table) assert.ok(M.coverageWords(cov, 2 * H).startsWith(words), `${cov} -> ${M.coverageWords(cov, 2 * H)}`);
  assert.equal(M.coverageWords(0.9, 600, 2), "Mostly complete, two gaps");
});

test("signal words: steady without gaps, usable with gaps", () => {
  const word = (hole) => { const c = M.segmentWindows(series(hrRuns([{ start: T0, seconds: 8 * H, every: 60, hole }]))).candidates.at(-1); return M.summarise(c, "en-GB").quality; };
  assert.equal(word(undefined), "Steady signal");
  assert.equal(word([T0 + 3 * H, T0 + 3 * H + 600]), "Usable, with gaps");
});

test("durationWords", () => {
  assert.equal(M.durationWords(7 * H + 40 * 60), "7 h 40 min");
  assert.equal(M.durationWords(50 * 60), "50 min");
  assert.equal(M.durationWords(26 * H), "1 day 2 h");
  assert.equal(M.durationWords(45), "45 seconds");
});

test("duplicates are dropped and counted; unsorted input is sorted", () => {
  const rows = hrRuns([{ start: T0, seconds: 600, every: 60 }]);
  const shuffled = [...rows].reverse().concat(rows.slice(0, 3));
  const s = series(shuffled);
  assert.equal(s.duplicate_count, 3);
  for (let i = 1; i < s.t.length; i++) assert.ok(s.t[i] > s.t[i - 1]);
});

test("interval series (sleep stages) give one candidate per session", () => {
  const iv = (a, b, state) => ({ start: T0 + a * 60, end: T0 + b * 60, state });
  const sig = { schema_version: 1, shape: "interval_series", kind: "sleep_stage", source_class: "connect", time: { utc_offset_s: 3600, zone: "Europe/Zurich" }, intervals: [iv(0, 30, "light"), iv(30, 90, "deep"), iv(90, 400, "rem"), iv(1440, 1800, "light")] };
  const { candidates } = M.segmentIntervals(sig);
  assert.deepEqual(candidates.map((c) => c.title), ["Night 1", "Night 2"]);
  assert.match(M.summarise(candidates[0], "en-GB").timeRange, /Europe\/Zurich/);
});

test("a large import built in slices (#96) equals the one-pass result, and gives the page turns in between", async () => {
  const meta = { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "Europe/Zurich" };
  const n = 600_000; // more than two slices
  const make = (naive, shuffled) => {
    const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const at = shuffled ? (i * 7919) % n : i;
      // A gap every 100,000 readings gives several windows; every 5,000th time repeats.
      t[i] = T0 + at - (at % 5000 === 1 ? 1 : 0) + Math.floor(at / 100_000) * 7200;
      v[i] = 50 + (at % 40);
      offset[i] = naive ? NaN : at < n / 2 ? 3600 : 7200;
    }
    return { t, v, offset, n, timed: true };
  };
  for (const [naive, shuffled] of [[false, false], [true, false], [false, true]]) {
    const whole = M.fromColumns(make(naive, shuffled), meta);
    const windows = M.segmentWindows(whole);
    let turns = 0;
    const timer = setInterval(() => { turns++; }, 0);
    const sliced = await M.fromColumnsSliced(make(naive, shuffled), meta);
    await M.prepareWindows(sliced);
    clearInterval(timer);
    assert.deepEqual(sliced, whole);
    assert.deepEqual(M.segmentWindows(sliced), windows);
    assert.ok(whole.duplicate_count > 0 && windows.candidates.length > 2);
    assert.ok(turns >= 3, `${turns} turns`);
  }
});
