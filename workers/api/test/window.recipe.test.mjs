// REL-206 (#50): trim and recipe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { mulberry32, T0 } from "./fixtures/import/generate.mjs";

const M = await bundleClient({
  "client/make/window-segment": ["fromColumns", "segmentWindows", "exactMedianDelta"],
  "client/make/window-recipe": ["trimToRecipe", "normalise", "trimBounds", "stepTrim", "minSpan", "selectionToSignal", "selectionStats", "TRIM_STEP_S", "normaliseRange", "selectionSummary", "traceRuns"],
});

function big(n = 100_000, every = 1) {
  const r = mulberry32(11);
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n).fill(3600);
  for (let i = 0; i < n; i++) { t[i] = T0 + i * every; v[i] = 60 + 15 * Math.sin(i / 900) + r() * 5; }
  return M.fromColumns({ t, v, offset, n, timed: true }, { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "UTC" });
}

test("100,000 samples: at most 600 numbers in 0..1, deterministic, trim changes the output, no time fields", () => {
  const s = big();
  const [c] = M.segmentWindows(s).candidates;
  const sel = { candidate_id: c.id, trim_start_s: c.start_s, trim_end_s: c.end_s };
  const a = M.trimToRecipe(s, c, sel);
  assert.ok(a.points.length <= 600 && a.points.length > 500);
  assert.ok(a.points.every((x) => x >= 0 && x <= 1));
  assert.deepEqual(M.trimToRecipe(s, c, sel), a);
  const trimmed = M.trimToRecipe(s, c, { ...sel, trim_start_s: c.start_s + 3600 });
  assert.notDeepEqual(trimmed, a);
  assert.deepEqual(Object.keys(a), ["points"]);
  assert.ok(!/^(t|ts|time|unit|offset|zone)$/.test(Object.keys(a).join()));
  assert.ok(!JSON.stringify(a).includes(String(T0).slice(0, 6)), "no epoch-like numbers");
});

test("normalise is unchanged from make.ts (flat input gives no points)", () => {
  assert.deepEqual(M.normalise([5, 5, 5, 5]), []);
  assert.deepEqual(M.normalise([1]), []);
  const out = M.normalise(Array.from({ length: 1200 }, (_, i) => i));
  assert.equal(out.length, 600);
});

test("trace: a gap is an open space at its own place in time, a lone reading is a run of its own, and the recipe does not change", () => {
  const t = [], hole = (i) => (i >= 100 && i < 160) || (i > 160 && i < 220);
  for (let i = 0; i < 400; i++) if (!hole(i)) t.push(T0 + i * 60);
  const n = t.length, s = M.fromColumns({ t: Float64Array.from(t), v: Float64Array.from(t, (_, i) => 60 + 9 * Math.sin(i / 20)), offset: new Float64Array(n).fill(0), n, timed: true }, { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "UTC" });
  // 60 minutes missing is more than the 15 that split a file, so the whole file is the candidate with gaps.
  const c = M.segmentWindows(s).candidates.at(-1);
  assert.equal(c.title, "Whole file");
  const runs = M.traceRuns(s, c);
  assert.equal(runs.length, c.gap_count + 1);
  assert.equal(runs[1].length, 1, "the lone reading at 160");
  const at = (i) => i / 399;
  for (const [got, want] of [[runs[0][0].x, 0], [runs[0].at(-1).x, at(99)], [runs[1][0].x, at(160)], [runs[2][0].x, at(220)], [runs[2].at(-1).x, 1]]) assert.ok(Math.abs(got - want) < 1e-9, `${got} ${want}`);
  assert.ok(runs.flat().every((p) => p.y >= 0 && p.y <= 1));
  assert.deepEqual(M.trimToRecipe(s, c, { candidate_id: c.id, trim_start_s: c.start_s, trim_end_s: c.end_s }).points, M.normalise([...s.v]));
});

test("trace: no gap is one line over the whole window, also with many readings; a flat one draws nothing", () => {
  const s = big();
  const [c] = M.segmentWindows(s).candidates;
  const runs = M.traceRuns(s, c);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0][0].x, runs[0].at(-1).x], [0, 1]);
  assert.ok(runs[0].length > 250 && runs[0].length <= 302);
  assert.deepEqual(M.traceRuns({ ...s, v: new Float64Array(s.v.length).fill(5) }, c), []);
});

test("trim: one-minute steps, End never closer to Start than the 8-sample floor", () => {
  const s = big(4 * 3600, 30); // 30-s samples: 8 samples span 210 s
  const [c] = M.segmentWindows(s).candidates;
  assert.equal(M.minSpan(s, c), 210);
  let sel = { candidate_id: c.id, trim_start_s: c.start_s, trim_end_s: c.end_s };
  sel = M.stepTrim(s, c, sel, "start", 1);
  assert.equal(sel.trim_start_s, c.start_s + M.TRIM_STEP_S);
  sel = M.stepTrim(s, c, sel, "start", -1);
  sel = M.stepTrim(s, c, sel, "start", -1);
  assert.equal(sel.trim_start_s, c.start_s, "cannot go before the window");
  const b = M.trimBounds(s, c, c.start_s + 7200, c.start_s + 7230);
  assert.ok(b.end - b.start >= 210);
  sel = { ...sel, trim_start_s: c.start_s + 7200, trim_end_s: c.start_s + 7200 + 210 };
  const after = M.stepTrim(s, c, sel, "end", -1);
  assert.equal(after.trim_end_s, sel.trim_end_s, "End cannot come closer than the floor");
});

test("selection → schema v1 signal; the D4 summary has exactly four keys and no time", () => {
  const s = big(6 * 3600, 60);
  const [c] = M.segmentWindows(s).candidates;
  const { signal, summary } = M.selectionToSignal(s, c, { candidate_id: c.id, trim_start_s: c.start_s + 600, trim_end_s: c.end_s });
  assert.equal(signal.schema_version, 1);
  assert.equal(signal.source_class, "import");
  assert.deepEqual(Object.keys(summary).sort(), ["coverage_band", "duration_band", "kind", "source_class"]);
  assert.ok(!/\d{9,}/.test(JSON.stringify(summary)));
  assert.equal(summary.coverage_band, "full");
});

test("normaliseRange gives exactly what normalise gives on a copied range", () => {
  const r = mulberry32(5);
  for (const n of [0, 1, 2, 7, 599, 600, 601, 1201, 50_000]) {
    const v = Float64Array.from({ length: n + 20 }, () => 40 + r() * 120);
    assert.deepEqual(M.normaliseRange(v, 10, 10 + n), M.normalise(Array.from(v.subarray(10, 10 + n))), `n=${n}`);
  }
  const withNaN = Float64Array.from([1, 2, NaN, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(M.normaliseRange(withNaN, 0, 10), M.normalise(Array.from(withNaN)));
});

test("exactMedianDelta matches a sorted median (odd and even counts)", () => {
  const r = mulberry32(9);
  for (const n of [2, 3, 4, 5, 10, 11, 1000, 1001]) {
    const t = new Float64Array(n);
    for (let i = 1; i < n; i++) t[i] = t[i - 1] + Math.round(r() * 100);
    const d = Array.from({ length: n - 1 }, (_, i) => t[i + 1] - t[i]).sort((a, b) => a - b);
    const h = d.length >> 1;
    assert.equal(M.exactMedianDelta(t, 0, n), d.length % 2 ? d[h] : (d[h - 1] + d[h]) / 2, `n=${n}`);
  }
});

test("selectionSummary equals windowSummary of the built signal", () => {
  const r = mulberry32(21);
  const n = 30_000;
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n).fill(3600);
  let x = T0;
  for (let i = 0; i < n; i++) { x += r() < 0.002 ? 600 + Math.round(r() * 3000) : 30 + Math.round(r() * 4); t[i] = x; v[i] = 50 + r() * 40; }
  const s = M.fromColumns({ t, v, offset, n, timed: true }, { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "UTC" });
  for (const c of M.segmentWindows(s).candidates) {
    for (const [da, db] of [[0, 0], [600, 0], [0, 1800], [3600, 3600]]) {
      const sel = M.trimBounds(s, c, c.start_s + da, c.end_s - db);
      const selection = { candidate_id: c.id, trim_start_s: sel.start, trim_end_s: sel.end };
      assert.deepEqual(M.selectionSummary(s, c, selection), M.selectionToSignal(s, c, selection).summary, `${c.id} ${da} ${db}`);
    }
  }
});
