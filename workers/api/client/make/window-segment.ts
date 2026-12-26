/**
 * Window segmentation and text summaries (REL-206, #50). Pure: no DOM.
 *
 * - `fromColumns` turns imported columns into a sorted, de-duplicated `Series`.
 * - `segmentWindows` splits a series into candidate windows.
 * - `summarise`, `coverageWords`, `durationWords` build the text that replaces the chart
 *   for screen readers and narrow screens.
 *
 * Coverage uses the REL-301 v1 rule (`GAP_FACTOR`, `MIN_GAP_S`, `COVERAGE_BANDS`), so the
 * band shown here is the band `windowSummary` stores.
 */
import { COVERAGE_BANDS, GAP_FACTOR, KIND_RANGES, MIN_GAP_S, SHORT_WINDOW_S, coverageBand, type IntervalSeriesV1 } from "../../src/signals/schema";
import { resolveWallTime } from "../import/time";
import type { CandidateLabel, Series, SourceClass, WindowCandidate } from "./window-types";

/** Split rule (proposal, tunable): a gap larger than max(10 × median interval, 15 min) starts a new run. */
export const SPLIT_FACTOR = 10;
export const SPLIT_MIN_S = 15 * 60;
/** Minimum finite samples for a run to be offered (the existing floor, make.ts:106). */
export const MIN_SAMPLES = 8;

// ---------- slices ----------

/**
 * A 60 MB file holds about 2.4 million readings; working through them in one go holds the main
 * thread for 300 ms on a slow device (#96). The long passes are generators that pause every
 * SLICE_ROWS rows: `runAll` drives one to the end at once, `runSliced` lets the page breathe
 * at each pause. The result is the same either way.
 */
const SLICE_ROWS = 262_144;
function runAll<T>(g: Generator<void, T>): T {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}
async function runSliced<T>(g: Generator<void, T>): Promise<T> {
  let r = g.next();
  while (!r.done) { await new Promise((res) => setTimeout(res, 0)); r = g.next(); }
  return r.value;
}

// ---------- building a series ----------

export interface ColumnsInput {
  t: Float64Array;
  v: Float64Array;
  /** Offset as written per sample; NaN where none was written. */
  offset: Float64Array;
  n: number;
  timed: boolean;
}

export interface SeriesMeta { kind: string; unit: string; source_class: SourceClass; deviceZone: string }

/**
 * Sort by time, drop exact duplicate timestamps (first kept), resolve offsets.
 * When no offset was written anywhere, times are wall-clock and are read in `deviceZone`.
 */
export function fromColumns(c: ColumnsInput, meta: SeriesMeta): Series {
  return runAll(buildSeries(c, meta));
}
/** The same series, built in slices so a large import never holds the main thread. */
export function fromColumnsSliced(c: ColumnsInput, meta: SeriesMeta): Promise<Series> {
  return runSliced(buildSeries(c, meta));
}

function* buildSeries(c: ColumnsInput, meta: SeriesMeta): Generator<void, Series> {
  const n = c.n;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  let sorted = true;
  for (let i = 1; i < n; i++) if (c.t[i] < c.t[i - 1]) { sorted = false; break; }
  yield;
  if (!sorted) idx.sort((a, b) => c.t[a] - c.t[b] || a - b);
  const t = new Float64Array(n), v = new Float64Array(n), off = new Int32Array(n);
  let anyOffset = false;
  for (let i = 0; i < n; i++) if (!Number.isNaN(c.offset[i])) { anyOffset = true; break; }
  const naive = c.timed && !anyOffset;
  let m = 0, dup = 0;
  let lastOff = 0;
  const offCache = new Map<number, number>(); // hour bucket -> offset, for wall-clock times
  for (let k = 0; k < n; k++) {
    if (k % SLICE_ROWS === 0 && k > 0) yield;
    const i = idx[k];
    let ti = c.t[i];
    let oi: number;
    if (!c.timed) oi = 0;
    else if (naive) {
      const hb = Math.floor(ti / 3600);
      let o = offCache.get(hb);
      if (o === undefined) { o = resolveWallTime(ti, meta.deviceZone).offset_s; offCache.set(hb, o); }
      oi = o;
      ti = ti - o;
    } else oi = Number.isNaN(c.offset[i]) ? lastOff : c.offset[i];
    lastOff = oi;
    if (m > 0 && ti === t[m - 1]) { dup++; continue; }
    t[m] = ti; v[m] = c.v[i]; off[m] = oi; m++;
  }
  return {
    kind: meta.kind, unit: meta.unit, source_class: meta.source_class,
    // No copy when nothing was dropped (the common case): a large import holds one copy, not two.
    t: m === n ? t : t.slice(0, m), v: m === n ? v : v.slice(0, m), offset_s: m === n ? off : off.slice(0, m),
    zone: naive ? meta.deviceZone : null,
    zone_source: !c.timed ? "none" : naive ? "device" : "file",
    timed: c.timed, duplicate_count: dup,
  };
}

// ---------- statistics on a sample range ----------

/** k-th smallest of `a` (0-based), in place, O(n) on average (Hoare quickselect). */
function selectK(a: Float64Array, k: number): number {
  let lo = 0, hi = a.length - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) { const x = a[i]; a[i] = a[j]; a[j] = x; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
}

/** Exact median of the deltas in [i0, i1): the same number as the REL-301 `quality()` median. */
export function exactMedianDelta(t: Float64Array, i0: number, i1: number): number {
  const n = i1 - i0 - 1;
  if (n <= 0) return 0;
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) d[i] = t[i0 + i + 1] - t[i0 + i];
  const h = n >> 1;
  if (n % 2) return selectK(d, h);
  const upper = selectK(d, h);
  // After selecting h, every value in [0, h) is <= upper; the lower middle is their maximum.
  let lower = -Infinity;
  for (let i = 0; i < h; i++) if (d[i] > lower) lower = d[i];
  return (lower + upper) / 2;
}

function medianDelta(t: Float64Array, i0: number, i1: number): number {
  const n = i1 - i0 - 1;
  if (n <= 0) return 0;
  if (n <= 20001) return exactMedianDelta(t, i0, i1);
  // Sample at most 20,001 deltas evenly for the median: bounded cost on huge runs (list display only).
  const step = Math.max(1, Math.floor(n / 20001));
  const d: number[] = [];
  for (let i = i0 + 1; i < i1; i += step) d.push(t[i] - t[i - 1]);
  d.sort((a, b) => a - b);
  const h = d.length >> 1;
  return d.length % 2 ? d[h] : (d[h - 1] + d[h]) / 2;
}

/**
 * Coverage over [i0, i1) with the REL-301 v1 time_series rule. With `exact`, the median gap is
 * computed over every delta (used for the stored D4 band); without it, runs above 20,001 deltas
 * use an evenly sampled median, which is enough for the list text.
 */
export function coverageOf(t: Float64Array, i0: number, i1: number, exact = false): { coverage_bp: number; expected: number; gaps: number; gapSeconds: number } {
  const n = i1 - i0;
  if (n <= 0) return { coverage_bp: 0, expected: 0, gaps: 0, gapSeconds: 0 };
  const exp = exact ? exactMedianDelta(t, i0, i1) : medianDelta(t, i0, i1);
  const threshold = Math.max(GAP_FACTOR * exp, MIN_GAP_S);
  let covered = exp, gaps = 0, gapSeconds = 0;
  for (let i = i0 + 1; i < i1; i++) {
    const d = t[i] - t[i - 1];
    if (d > threshold) { gaps++; gapSeconds += d - exp; covered += exp; } else covered += d;
  }
  const span = t[i1 - 1] - t[i0] + exp;
  const bp = span > 0 ? Math.max(0, Math.min(10000, Math.round((covered / span) * 10000))) : 0;
  return { coverage_bp: bp, expected: exp, gaps, gapSeconds };
}

export function offsetAt(series: Series, t: number): number {
  // Binary search for the last sample at or before t.
  const a = series.t;
  let lo = 0, hi = a.length - 1;
  if (hi < 0) return 0;
  if (t <= a[0]) return series.offset_s[0];
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid] <= t) lo = mid; else hi = mid - 1; }
  return series.offset_s[lo];
}

const isNightKind = (k: string) => /sleep/.test(k);
const isWorkoutKind = (k: string) => /workout/.test(k);

function labelFor(kind: string, startLocalHour: number, duration: number): CandidateLabel {
  if (isWorkoutKind(kind)) return "Workout";
  if (isNightKind(kind)) return "Night";
  if (/heart/.test(kind) && duration >= 3 * 3600 && (startLocalHour >= 18 || startLocalHour < 4)) return "Night";
  return "Segment";
}

function makeCandidate(series: Series, i0: number, i1: number, label: CandidateLabel, ord: number, id: string): WindowCandidate {
  const t = series.t;
  const count = i1 - i0;
  const start = t[i0], end = t[i1 - 1];
  const cov = coverageOf(t, i0, i1);
  const range = KIND_RANGES[series.kind];
  let oor = false;
  if (range) for (let i = i0; i < i1; i++) if (series.v[i] < range.min || series.v[i] > range.max) { oor = true; break; }
  const span = end - start;
  const band = coverageBand(cov.coverage_bp);
  const state = count < MIN_SAMPLES ? "empty" : band === "full" || band === "most" ? "ok" : "partial";
  return {
    id, label, title: label === "Whole file" ? "Whole file" : `${label} ${ord}`,
    signal_kind: series.kind,
    start_s: start, end_s: end,
    utc_offset_start_s: series.offset_s[i0], utc_offset_end_s: series.offset_s[i1 - 1],
    zone: series.zone, zone_source: series.zone_source, timed: series.timed,
    sample_count: count,
    coverage: cov.coverage_bp / 10000, coverage_band: band,
    gap_count: cov.gaps, gap_seconds_total: Math.round(cov.gapSeconds), expected_interval_s: cov.expected,
    quality: oor ? "out_of_range" : span < SHORT_WINDOW_S ? "short" : "steady",
    state,
    reason: state === "empty" ? "Fewer than 8 readings, so there is nothing to draw from." : undefined,
    i0, i1,
  };
}

/**
 * Candidate windows for a series. Returns the runs (labelled Night / Workout / Segment,
 * numbered per label), a "Whole file" candidate when there is more than one run, and how many
 * runs were dropped for having fewer than 8 samples.
 */
export function segmentWindows(series: Series): Segments {
  return prepared.get(series) ?? runAll(findWindows(series));
}
type Segments = { candidates: WindowCandidate[]; dropped: number };
const prepared = new WeakMap<Series, Segments>();
/** Finds the windows of a large series in slices; `segmentWindows` then answers at once. */
export async function prepareWindows(series: Series): Promise<void> {
  prepared.set(series, await runSliced(findWindows(series)));
}

function* findWindows(series: Series): Generator<void, Segments> {
  const t = series.t;
  const n = t.length;
  if (n === 0) return { candidates: [], dropped: 0 };
  if (!series.timed) {
    const c = makeCandidate(series, 0, n, "Whole file", 1, "w0");
    return { candidates: [c], dropped: 0 };
  }
  const split = Math.max(SPLIT_FACTOR * medianDelta(t, 0, n), SPLIT_MIN_S);
  yield;
  const runs: [number, number][] = [];
  let s = 0;
  for (let i = 1; i < n; i++) if (t[i] - t[i - 1] > split) { runs.push([s, i]); s = i; }
  runs.push([s, n]);
  const kept = runs.filter(([a, b]) => b - a >= MIN_SAMPLES);
  const counters: Record<string, number> = {};
  const candidates: WindowCandidate[] = [];
  let since = SLICE_ROWS; // rows looked at since the last pause; the split pass was a full slice
  for (const [k, [a, b]] of kept.entries()) {
    if (since >= SLICE_ROWS) { yield; since = 0; }
    since += b - a;
    const startLocalHour = new Date((t[a] + series.offset_s[a]) * 1000).getUTCHours();
    const label = labelFor(series.kind, startLocalHour, t[b - 1] - t[a]);
    counters[label] = (counters[label] ?? 0) + 1;
    candidates.push(makeCandidate(series, a, b, label, counters[label], `w${k + 1}`));
  }
  yield;
  if (kept.length > 1) candidates.push(makeCandidate(series, 0, n, "Whole file", 1, "w0"));
  return { candidates, dropped: runs.length - kept.length };
}

/** Interval series (sleep stages from connect): one candidate per contiguous session. */
export function segmentIntervals(sig: IntervalSeriesV1): { candidates: WindowCandidate[]; dropped: number } {
  const iv = [...sig.intervals].sort((a, b) => a.start - b.start);
  if (!iv.length) return { candidates: [], dropped: 0 };
  const sessions: [number, number][] = [];
  let s = 0;
  for (let i = 1; i < iv.length; i++) if (iv[i].start - iv[i - 1].end > SPLIT_MIN_S * 4) { sessions.push([s, i]); s = i; }
  sessions.push([s, iv.length]);
  const offAt = (x: number) => {
    let o = sig.time.utc_offset_s;
    for (const ch of sig.time.offset_changes ?? []) if (ch.t <= x) o = ch.utc_offset_s;
    return o;
  };
  const candidates = sessions.map(([a, b], k): WindowCandidate => {
    const start = iv[a].start, end = iv[b - 1].end;
    let covered = 0;
    for (let i = a; i < b; i++) covered += iv[i].end - iv[i].start;
    const bp = end > start ? Math.min(10000, Math.round((covered / (end - start)) * 10000)) : 0;
    const band = coverageBand(bp);
    const label: CandidateLabel = isNightKind(sig.kind) ? "Night" : isWorkoutKind(sig.kind) ? "Workout" : "Segment";
    return {
      id: `w${k + 1}`, label, title: `${label} ${k + 1}`, signal_kind: sig.kind,
      start_s: start, end_s: end, utc_offset_start_s: offAt(start), utc_offset_end_s: offAt(end),
      zone: sig.time.zone ?? null, zone_source: "file", timed: true,
      sample_count: b - a, coverage: bp / 10000, coverage_band: band,
      gap_count: 0, gap_seconds_total: Math.max(0, Math.round(end - start - covered)), expected_interval_s: 0,
      quality: end - start < SHORT_WINDOW_S ? "short" : "steady",
      state: band === "full" || band === "most" ? "ok" : "partial", i0: a, i1: b,
    };
  });
  return { candidates, dropped: 0 };
}

// ---------- words ----------

export function durationWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const totalMin = Math.round(s / 60);
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  const parts: string[] = [];
  if (d) parts.push(d === 1 ? "1 day" : `${d} days`);
  if (h) parts.push(`${h} h`);
  if (m || !parts.length) parts.push(`${m} min`);
  return parts.join(" ");
}

/** Coverage in words, keyed to the REL-301 v1 bands. */
export function coverageWords(coverage: number, gapSeconds: number, gapCount = 0): string {
  // A connect window that is listed but not read yet (REL-205 #72).
  if (!Number.isFinite(coverage)) return "Coverage is known once the window is read";
  const band = coverageBand(Math.round(coverage * 10000));
  const gaps = gapCount === 0 ? "" : gapCount === 1 ? "one gap" : gapCount === 2 ? "two gaps" : `${gapCount} gaps`;
  switch (band) {
    case "full":
      return "Full coverage";
    case "most":
      return gaps ? `Mostly complete, ${gaps}` : "Mostly complete";
    case "partial":
      return `Partial coverage, ${durationWords(gapSeconds)} missing${gaps ? " in " + gaps : ""}`;
    default:
      return `Sparse: ${durationWords(gapSeconds)} missing${gaps ? " in " + gaps : ""}`;
  }
}

export const COVERAGE_BAND_EDGES = COVERAGE_BANDS;

export function offsetWords(offsetS: number): string {
  const sign = offsetS < 0 ? "−" : "+";
  const a = Math.abs(offsetS);
  return `UTC${sign}${String(Math.floor(a / 3600)).padStart(2, "0")}:${String(Math.floor((a % 3600) / 60)).padStart(2, "0")}`;
}

function validZone(z: string | null): z is string {
  if (!z) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; }
}

/** Local clock time and date at a fixed offset (the offset is what the file says). */
function localParts(t: number, offsetS: number, locale: string) {
  const d = new Date((t + offsetS) * 1000);
  const time = new Intl.DateTimeFormat(locale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  return { time, date };
}

export interface SummaryParts {
  label: string;
  date: string;
  timeRange: string;
  duration: string;
  coverage: string;
  quality: string;
  zoneNote: string | null;
  /** Everything above in one sentence, for the accessible name and the text alternative. */
  sentence: string;
}

const QUALITY_WORDS: Record<WindowCandidate["quality"], string> = {
  steady: "Steady signal",
  out_of_range: "Some readings outside the usual range",
  short: "Shorter than 15 minutes",
  unread: "Known once the window is read",
};
const qualityWords = (c: WindowCandidate) => (c.quality === "steady" && c.gap_seconds_total > 0 ? "Usable, with gaps" : QUALITY_WORDS[c.quality]);

/**
 * Text summary in the issue's order: label; weekday and date in the window's own zone;
 * local time range with UTC offset and zone; duration; coverage; quality.
 */
export function summarise(c: WindowCandidate, locale = "en-GB", deviceZone?: string): SummaryParts {
  const label = c.title;
  if (!c.timed) {
    const sentence = `${label}. This file has no time column, so it is drawn in row order. ${c.sample_count} readings. ${QUALITY_WORDS[c.quality]}.`;
    return { label, date: "", timeRange: "", duration: `${c.sample_count} readings`, coverage: "", quality: QUALITY_WORDS[c.quality], zoneNote: "No times in the file.", sentence };
  }
  const zoneName = c.zone_source === "device" || validZone(c.zone) ? c.zone : null;
  const a = localParts(c.start_s, c.utc_offset_start_s, locale);
  const b = localParts(c.end_s, c.utc_offset_end_s, locale);
  const changed = c.utc_offset_start_s !== c.utc_offset_end_s;
  const zoneTxt = zoneName ? `, ${zoneName}` : "";
  const timeRange = changed
    ? `${a.time} ${offsetWords(c.utc_offset_start_s)} to ${b.time} ${offsetWords(c.utc_offset_end_s)}${zoneTxt}`
    : `${a.time} to ${b.time}, ${offsetWords(c.utc_offset_start_s)}${zoneTxt}`;
  let zoneNote: string | null = null;
  if (c.zone_source === "device") zoneNote = `Time zone not given in the file. Shown in this device's time zone, ${deviceZone ?? c.zone}.`;
  else if (!zoneName) zoneNote = "Times are shown at the UTC offset written in the file; the zone name is not given.";
  if (changed) zoneNote = `${zoneNote ? zoneNote + " " : ""}The UTC offset changes inside this window, so each end is shown with its own offset. The duration is elapsed time.`;
  const duration = durationWords(c.end_s - c.start_s);
  const coverage = coverageWords(c.coverage, c.gap_seconds_total, c.gap_count);
  const quality = qualityWords(c);
  // Not read yet: the coverage words already say so, and "Known once…" alone would not say of what.
  const sentence = [label, a.date, timeRange, duration, coverage, ...(c.quality === "unread" ? [] : [quality])].join(". ") + "." + (zoneNote ? " " + zoneNote : "");
  return { label, date: a.date, timeRange, duration, coverage, quality, zoneNote, sentence };
}
