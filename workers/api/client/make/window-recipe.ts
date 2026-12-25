/**
 * Trim and recipe (REL-206, #50). Pure: no DOM.
 *
 * `trimToRecipe` returns at most 600 unitless points in 0..1 with no time, unit or offset.
 * `normalise` is moved here from make.ts:82-91, unchanged in behaviour.
 * `trimBounds` / `stepTrim` enforce the trim rules: one-minute steps, End never closer to
 * Start than the 8-sample floor.
 * `selectionToSignal` builds the schema v1 signal for the chosen window only, so
 * `windowSummary` (D4) can be taken from it.
 */
import { GAP_FACTOR, MIN_GAP_S, coverageBand, durationBand, parseSignalV1, windowSummary, type TimeSeriesV1, type WindowSummary } from "../../src/signals/schema";
import { coverageOf, MIN_SAMPLES } from "./window-segment";
import type { Series, WindowCandidate, WindowSelection } from "./window-types";

export const TRIM_STEP_S = 60;
export const MAX_POINTS = 600;

/** Robust 0..1 scaling (2nd–98th percentile) and downsampling to ≤ 600 points. (Moved from make.ts.) */
export function normalise(values: number[]): number[] {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return [];
  const step = Math.max(1, Math.ceil(v.length / 600));
  const ds: number[] = [];
  for (let i = 0; i < v.length; i += step) { const seg = v.slice(i, i + step); ds.push(seg.reduce((a, b) => a + b, 0) / seg.length); }
  const sorted = [...ds].sort((a, b) => a - b), lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  if (!(hi > lo)) return [];
  return ds.map((x) => Math.max(0, Math.min(1, (x - lo) / (hi - lo))));
}

/** Index range [i0, i1) of samples inside [from, to]. */
export function indexRange(t: Float64Array, i0: number, i1: number, from: number, to: number): [number, number] {
  let lo = i0, hi = i1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < from) lo = m + 1; else hi = m; }
  const a = lo;
  lo = a; hi = i1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= to) lo = m + 1; else hi = m; }
  return [a, lo];
}

/**
 * Smallest allowed distance between Start and End: the time spanned by the first 8 samples
 * of the candidate, at least one step.
 */
export function minSpan(series: Series, c: WindowCandidate): number {
  const k = Math.min(c.i0 + MIN_SAMPLES - 1, c.i1 - 1);
  return Math.max(TRIM_STEP_S, series.t[k] - series.t[c.i0]);
}

/** Clamp a selection to the candidate and the minimum span; snaps to whole minutes from the start. */
export function trimBounds(series: Series, c: WindowCandidate, start: number, end: number): { start: number; end: number } {
  const span = minSpan(series, c);
  const snap = (x: number) => c.start_s + Math.round((x - c.start_s) / TRIM_STEP_S) * TRIM_STEP_S;
  let s = Math.max(c.start_s, Math.min(snap(start), c.end_s));
  let e = Math.min(c.end_s, Math.max(end === c.end_s ? end : snap(end), c.start_s));
  if (e - s < span) {
    // Keep whichever end moved last in place and push the other, inside the window.
    if (s + span <= c.end_s) e = Math.max(e, s + span);
    else { e = c.end_s; s = Math.max(c.start_s, e - span); }
  }
  return { start: s, end: Math.min(e, c.end_s) };
}

/** One step of a trim button: which end, which direction. */
export function stepTrim(series: Series, c: WindowCandidate, sel: WindowSelection, which: "start" | "end", dir: -1 | 1): WindowSelection {
  const span = minSpan(series, c);
  let { trim_start_s: s, trim_end_s: e } = sel;
  if (which === "start") s = Math.max(c.start_s, Math.min(s + dir * TRIM_STEP_S, e - span));
  else e = Math.min(c.end_s, Math.max(e + dir * TRIM_STEP_S, s + span));
  return { ...sel, trim_start_s: s, trim_end_s: e };
}

/** Coverage and duration of the trimmed selection, for the status text. */
export function selectionStats(series: Series, c: WindowCandidate, sel: WindowSelection) {
  const [a, b] = indexRange(series.t, c.i0, c.i1, sel.trim_start_s, sel.trim_end_s);
  const cov = coverageOf(series.t, a, b);
  return { sample_count: b - a, coverage: cov.coverage_bp / 10000, gap_count: cov.gaps, gap_seconds: cov.gapSeconds, duration_s: sel.trim_end_s - sel.trim_start_s };
}

/** The recipe input: at most 600 numbers in 0..1. No time, unit or offset. */
export function trimToRecipe(series: Series, c: WindowCandidate, sel: WindowSelection): { points: number[] } {
  const [a, b] = indexRange(series.t, c.i0, c.i1, sel.trim_start_s, sel.trim_end_s);
  return { points: normaliseRange(series.v, a, b).slice(0, MAX_POINTS) };
}

/**
 * `normalise` over v[a, b) without copying the range into a JS array: same buckets, same sums
 * in the same order, so the same numbers. Falls back to `normalise` if the range holds a
 * non-finite value (normalise drops those before bucketing).
 */
export function normaliseRange(v: Float64Array, a: number, b: number): number[] {
  for (let i = a; i < b; i++) if (!Number.isFinite(v[i])) return normalise(Array.from(v.subarray(a, b)));
  const n = b - a;
  if (n < 2) return [];
  const step = Math.max(1, Math.ceil(n / 600));
  const ds: number[] = [];
  for (let i = 0; i < n; i += step) {
    const end = Math.min(n, i + step);
    let sum = 0;
    for (let k = i; k < end; k++) sum = sum + v[a + k];
    ds.push(sum / (end - i));
  }
  const sorted = [...ds].sort((x, y) => x - y), lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  if (!(hi > lo)) return [];
  return ds.map((x) => Math.max(0, Math.min(1, (x - lo) / (hi - lo))));
}

/**
 * The D4 summary for a selection without building the signal: the same four fields
 * `windowSummary(selectionToSignal(...).signal)` gives (tested), at typed-array cost, so
 * Continue does not block on a two-million-sample window.
 */
export function selectionSummary(series: Series, c: WindowCandidate, sel: WindowSelection): WindowSummary {
  const [a, b] = indexRange(series.t, c.i0, c.i1, sel.trim_start_s, sel.trim_end_s);
  if (!series.timed) {
    const t = new Float64Array(b - a);
    for (let i = 0; i < t.length; i++) t[i] = 1 + i;
    return { source_class: series.source_class, kind: series.kind, duration_band: b > a ? durationBand(t[t.length - 1] - t[0]) : null, coverage_band: b > a ? coverageBand(coverageOf(t, 0, t.length, true).coverage_bp) : null };
  }
  return {
    source_class: series.source_class,
    kind: series.kind,
    duration_band: b > a ? durationBand(series.t[b - 1] - series.t[a]) : null,
    coverage_band: b > a ? coverageBand(coverageOf(series.t, a, b, true).coverage_bp) : null,
  };
}

/**
 * The schema v1 signal for the selection only, validated on the import path, and its D4 summary.
 * Built per selection so memory is bounded by the window, not the file.
 */
export function selectionToSignal(series: Series, c: WindowCandidate, sel: WindowSelection): { signal: TimeSeriesV1; summary: WindowSummary } {
  const [a, b] = indexRange(series.t, c.i0, c.i1, sel.trim_start_s, sel.trim_end_s);
  const samples: { t: number; v: number }[] = [];
  const changes: { t: number; utc_offset_s: number }[] = [];
  for (let i = a; i < b; i++) {
    samples.push({ t: series.timed ? series.t[i] : 1 + i - a, v: series.v[i] });
    if (i > a && series.offset_s[i] !== series.offset_s[i - 1]) changes.push({ t: series.t[i], utc_offset_s: series.offset_s[i] });
  }
  const raw = {
    schema_version: 1,
    shape: "time_series",
    kind: series.kind,
    source_class: series.source_class,
    unit: series.unit,
    time: { utc_offset_s: series.offset_s[a] ?? 0, ...(series.zone ? { zone: series.zone } : {}), ...(changes.length ? { offset_changes: changes } : {}) },
    samples,
  };
  const signal = parseSignalV1(raw, { path: series.source_class === "connect" ? "connect" : "import" }) as TimeSeriesV1;
  return { signal, summary: windowSummary(signal) };
}

/**
 * The trace drawing (aria-hidden): runs of points in 0..1, x by time, so a gap (coverageOf's rule)
 * is an open space between two runs. Without times, x is the row. Drawing only: the recipe's
 * points come from `trimToRecipe`.
 */
export function traceRuns(series: Series, c: WindowCandidate, max = 300): { x: number; y: number }[][] {
  const { t, v } = series;
  const gap = series.timed ? Math.max(GAP_FACTOR * c.expected_interval_s, MIN_GAP_S) : Infinity;
  const step = Math.max(1, Math.ceil((c.i1 - c.i0) / max));
  const runs: number[][] = [];
  for (let i = c.i0; i < c.i1; i++) {
    const starts = i === c.i0 || t[i] - t[i - 1] > gap;
    if (starts) runs.push([]);
    const ends = i === c.i1 - 1 || t[i + 1] - t[i] > gap;
    if ((starts || ends || (i - c.i0) % step === 0) && Number.isFinite(v[i])) runs[runs.length - 1].push(i);
  }
  const sorted = runs.flat().map((i) => v[i]).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  if (!(hi > lo)) return [];
  const x0 = series.timed ? t[c.i0] : c.i0, span = (series.timed ? t[c.i1 - 1] : c.i1 - 1) - x0;
  return runs.filter((r) => r.length).map((r) => r.map((i) => ({ x: ((series.timed ? t[i] : i) - x0) / span, y: Math.max(0, Math.min(1, (v[i] - lo) / (hi - lo))) })));
}
