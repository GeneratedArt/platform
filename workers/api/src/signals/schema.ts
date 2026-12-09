/**
 * SignalV1: the versioned, isomorphic signal contract (REL-301, #34).
 *
 * One module, used by the browser import and connect adapters and by the
 * tests. It must stay free of Worker-only APIs so `client/*` can import
 * it (tsconfig.client.json typechecks it under the DOM lib).
 *
 * No HTTP route accepts a signal or any part of one (D3). The browser
 * parses, canonicalises and summarises; only `windowSummary()` (source
 * class, kind, duration band, coverage band) may ever be stored as
 * provenance (D4). Window times and the IANA zone never leave the page.
 *
 * Every constant below (gap factor, thresholds, band edges, allowed
 * kinds and states) is part of version 1. Changing any of them means a
 * new SCHEMA_VERSION, never an edit to version 1.
 */

import {
  SignalError,
  isNum,
  isUnixSeconds,
  timestampErrorCode,
  MAX_UNIX_SECONDS,
} from "./shapes";

export { SignalError, MAX_UNIX_SECONDS };

// ---- version and constants --------------------------------------------

export const SCHEMA_VERSION = 1 as const;

/** A delta is a gap when it exceeds max(GAP_FACTOR x expected interval, MIN_GAP_S). */
export const GAP_FACTOR = 3;
export const MIN_GAP_S = 60;

/** UTC offsets are whole seconds within +/-14 h. */
export const MAX_UTC_OFFSET_S = 50_400;

/** `short_window` flag: a window shorter than this many seconds. */
export const SHORT_WINDOW_S = 15 * 60;

export const MAX_UNIT_LENGTH = 32;
export const MAX_KIND_LENGTH = 64;
export const MAX_STATE_LENGTH = 64;
export const MAX_LABEL_LENGTH = 120;
export const MAX_ZONE_LENGTH = 64;

export const SIGNAL_V1_SHAPES = [
  "time_series",
  "interval_series",
  "point_events",
  "categorical",
] as const;
export type SignalV1Shape = (typeof SIGNAL_V1_SHAPES)[number];

/** Shapes the connect path may produce (D1). */
export const CONNECT_SHAPES = ["time_series", "interval_series"] as const;

/** Kinds the connect path may produce (D1), and the shape each must have. */
export const CONNECT_KINDS = ["heart_rate", "sleep_stage", "workout_heart_rate"] as const;
export type ConnectKind = (typeof CONNECT_KINDS)[number];
export const CONNECT_KIND_SHAPE: Readonly<Record<ConnectKind, SignalV1Shape>> = {
  heart_rate: "time_series",
  sleep_stage: "interval_series",
  workout_heart_rate: "time_series",
};

/** Allowed states for an interval_series of kind `sleep_stage`. */
export const SLEEP_STATES = [
  "awake",
  "light",
  "deep",
  "rem",
  "asleep",
  "restless",
  "unknown",
] as const;

/** Plausible value ranges (inclusive) for known time_series kinds; outside sets `out_of_range`. */
export const KIND_RANGES: Readonly<Record<string, { min: number; max: number }>> = {
  heart_rate: { min: 25, max: 250 },
  workout_heart_rate: { min: 25, max: 250 },
};

export const SOURCE_CLASSES = ["connect", "import", "sample"] as const;
export type SourceClass = (typeof SOURCE_CLASSES)[number];
export type SignalPath = "connect" | "import";

/** Coverage bands, highest first: a band applies when coverage_bp >= min_bp. */
export const COVERAGE_BANDS = [
  { band: "full", min_bp: 9500 },
  { band: "most", min_bp: 7500 },
  { band: "partial", min_bp: 4000 },
  { band: "sparse", min_bp: 0 },
] as const;
export type CoverageBand = (typeof COVERAGE_BANDS)[number]["band"];

const HOUR = 3600;
const DAY = 24 * HOUR;

/**
 * Duration band edges in seconds, ascending: a duration d falls in the
 * band whose [min_s, max_s) contains it. One-hour bands from 1 h to 24 h.
 */
export const DURATION_BANDS: readonly { band: string; min_s: number; max_s: number }[] = [
  { band: "<15 min", min_s: 0, max_s: 15 * 60 },
  { band: "15–60 min", min_s: 15 * 60, max_s: HOUR },
  ...Array.from({ length: 23 }, (_, i) => ({
    band: `${i + 1}–${i + 2} h`,
    min_s: (i + 1) * HOUR,
    max_s: (i + 2) * HOUR,
  })),
  { band: "1–3 d", min_s: DAY, max_s: 3 * DAY },
  { band: "3–14 d", min_s: 3 * DAY, max_s: 14 * DAY },
  { band: ">14 d", min_s: 14 * DAY, max_s: Infinity },
];

export const SIGNAL_ERROR_CODES = [
  "schema_version_required",
  "schema_version_unsupported",
  "shape_not_supported",
  "shape_not_allowed_for_connect",
  "kind_not_allowed_for_connect",
  "timestamp_in_milliseconds",
  "invalid_offset",
  "unit_required",
  "invalid_signal",
  "invalid_sample",
  "invalid_interval",
  "empty_signal",
] as const;
export type SignalErrorCode = (typeof SIGNAL_ERROR_CODES)[number];

// ---- types --------------------------------------------------------------

export interface OffsetChange {
  /** Unix seconds at which the offset takes effect. */
  t: number;
  utc_offset_s: number;
}

export interface SignalTime {
  /** UTC offset at window start, whole seconds within +/-MAX_UTC_OFFSET_S. */
  utc_offset_s: number;
  /**
   * IANA zone name, only to label times in the picker. It reveals
   * location: never part of a recipe, of windowSummary, or of a request.
   */
  zone?: string;
  offset_changes?: OffsetChange[];
}

interface SignalV1Common {
  schema_version: typeof SCHEMA_VERSION;
  kind: string;
  source_class: SourceClass;
  time: SignalTime;
}

export interface TimeSeriesV1 extends SignalV1Common {
  shape: "time_series";
  unit: string;
  samples: { t: number; v: number }[];
}

export interface IntervalSeriesV1 extends SignalV1Common {
  shape: "interval_series";
  intervals: { start: number; end: number; state: string }[];
}

export interface PointEventsV1 extends SignalV1Common {
  shape: "point_events";
  events: { t: number; label?: string }[];
}

export interface CategoricalV1 extends SignalV1Common {
  shape: "categorical";
  buckets: { label: string; weight: number }[];
}

export type SignalV1 = TimeSeriesV1 | IntervalSeriesV1 | PointEventsV1 | CategoricalV1;

/** What canonicalisation removed or changed, accumulated across calls. */
export interface CanonicalCounts {
  /** Samples collapsed into an equal-t neighbour, identical intervals, merged buckets. */
  duplicate_count: number;
  /** Intervals clipped or dropped because a later-starting interval overlapped them. */
  overlap_count: number;
}

export type CanonicalSignalV1 = SignalV1 & { canonical: CanonicalCounts };

export type QualityFlag = "out_of_range" | "single_state" | "short_window";

export interface SignalQuality {
  /** Median successive delta in seconds; null for categorical. */
  expected_interval_s: number | null;
  gaps: { start: number; end: number }[];
  gap_count: number;
  longest_gap_s: number;
  duplicate_count: number;
  overlap_count: number;
  /** Covered time over window span, 0..10000; null for categorical. */
  coverage_bp: number | null;
  flags: QualityFlag[];
}

/** The only part of a signal allowed to be stored as provenance (D4). */
export interface WindowSummary {
  source_class: SourceClass;
  kind: string;
  /** Null for categorical, which has no window. */
  duration_band: string | null;
  /** Null for categorical, which has no window. */
  coverage_band: CoverageBand | null;
}

// ---- parsing ------------------------------------------------------------

function fail(code: SignalErrorCode, message: string): SignalError {
  return new SignalError(message, code);
}

function failAt(code: SignalErrorCode, message: string, i: number): SignalError {
  return new SignalError(`${message} (index ${i})`, code);
}

function tsCode(v: unknown, fallback: SignalErrorCode): SignalErrorCode {
  return timestampErrorCode(v, fallback) as SignalErrorCode;
}

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function includes<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

function requireArray(v: unknown, name: string): unknown[] {
  if (!Array.isArray(v) || v.length === 0) {
    throw fail("empty_signal", `${name} must be a non-empty array`);
  }
  return v;
}

function isOffset(v: unknown): v is number {
  return isNum(v) && Number.isInteger(v) && Math.abs(v) <= MAX_UTC_OFFSET_S;
}

/** IANA-looking name such as `Europe/London` or `UTC`; letters, digits, `_+-/`. */
const ZONE_RE = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/;

function parseTime(v: unknown): SignalTime {
  if (!isObject(v)) throw fail("invalid_offset", "time must be an object with utc_offset_s");
  if (!isOffset(v.utc_offset_s)) {
    throw fail(
      "invalid_offset",
      `time.utc_offset_s must be whole seconds within ±${MAX_UTC_OFFSET_S}`,
    );
  }
  const out: SignalTime = { utc_offset_s: v.utc_offset_s };
  if (v.zone !== undefined) {
    if (typeof v.zone !== "string" || v.zone.length > MAX_ZONE_LENGTH || !ZONE_RE.test(v.zone)) {
      throw fail("invalid_signal", "time.zone must be an IANA zone name");
    }
    out.zone = v.zone;
  }
  if (v.offset_changes !== undefined) {
    if (!Array.isArray(v.offset_changes)) {
      throw fail("invalid_offset", "time.offset_changes must be an array");
    }
    const seen = new Map<number, number>();
    out.offset_changes = v.offset_changes.map((raw, i) => {
      if (!isObject(raw)) throw failAt("invalid_offset", "offset change must be an object", i);
      if (!isUnixSeconds(raw.t)) {
        throw failAt(tsCode(raw.t, "invalid_offset"), "offset change t must be unix seconds", i);
      }
      if (!isOffset(raw.utc_offset_s)) {
        throw failAt(
          "invalid_offset",
          `offset change utc_offset_s must be whole seconds within ±${MAX_UTC_OFFSET_S}`,
          i,
        );
      }
      const prior = seen.get(raw.t);
      if (prior !== undefined && prior !== raw.utc_offset_s) {
        throw failAt("invalid_offset", "two different offsets at the same instant", i);
      }
      seen.set(raw.t, raw.utc_offset_s);
      return { t: raw.t, utc_offset_s: raw.utc_offset_s };
    });
  }
  return out;
}

/**
 * Validate and narrow untrusted input to a SignalV1.
 *
 * Strict on purpose. Unknown fields are dropped: the result is built
 * from scratch, so nothing an adapter attached (coordinates, device ids)
 * rides along. The result is validated but not canonical; call
 * `canonicalise` for a deterministic form.
 */
export function parseSignalV1(input: unknown, opts: { path: SignalPath }): SignalV1 {
  const path = opts.path;
  if (path !== "connect" && path !== "import") {
    throw fail("invalid_signal", `unknown path: ${String(path)}`);
  }
  if (!isObject(input)) throw fail("invalid_signal", "signal must be an object");
  const s = input;

  if (s.schema_version === undefined || s.schema_version === null) {
    throw fail("schema_version_required", "schema_version is required");
  }
  if (s.schema_version !== SCHEMA_VERSION) {
    throw fail(
      "schema_version_unsupported",
      `schema_version ${String(s.schema_version)} is not supported (expected ${SCHEMA_VERSION})`,
    );
  }

  // spatial_trace is refused on both paths (D14: no route geometry).
  if (!includes(SIGNAL_V1_SHAPES, s.shape)) {
    throw fail("shape_not_supported", `shape not supported: ${String(s.shape)}`);
  }
  const shape = s.shape;
  if (path === "connect" && !includes(CONNECT_SHAPES, shape)) {
    throw fail("shape_not_allowed_for_connect", `shape ${shape} is not allowed on the connect path`);
  }

  const kind = str(s.kind, MAX_KIND_LENGTH);
  if (!kind) throw fail("invalid_signal", "signal kind is required");
  if (path === "connect") {
    if (!includes(CONNECT_KINDS, kind) || CONNECT_KIND_SHAPE[kind] !== shape) {
      throw fail(
        "kind_not_allowed_for_connect",
        `kind ${kind} with shape ${shape} is not allowed on the connect path`,
      );
    }
  }

  if (!includes(SOURCE_CLASSES, s.source_class)) {
    throw fail("invalid_signal", "source_class must be connect, import or sample");
  }
  const source_class = s.source_class;
  if (path === "connect" ? source_class !== "connect" : source_class === "connect") {
    throw fail("invalid_signal", `source_class ${source_class} does not match the ${path} path`);
  }

  const time = parseTime(s.time);
  const common = { schema_version: SCHEMA_VERSION, shape, kind, source_class, time };

  switch (shape) {
    case "time_series": {
      if (s.unit === undefined || s.unit === null || (typeof s.unit === "string" && !s.unit.trim())) {
        throw fail("unit_required", "time_series unit is required");
      }
      const unit = str(s.unit, MAX_UNIT_LENGTH);
      if (!unit) {
        throw fail("unit_required", `time_series unit must be a string of at most ${MAX_UNIT_LENGTH} chars`);
      }
      const raw = requireArray(s.samples, "samples");
      const samples = new Array<{ t: number; v: number }>(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        if (!isObject(r)) throw failAt("invalid_sample", "sample must be an object", i);
        if (!isUnixSeconds(r.t)) throw failAt(tsCode(r.t, "invalid_sample"), "sample.t must be unix seconds", i);
        if (!isNum(r.v)) throw failAt("invalid_sample", "sample.v must be a finite number", i);
        samples[i] = { t: r.t, v: r.v };
      }
      return { ...common, shape, unit, samples };
    }

    case "interval_series": {
      const raw = requireArray(s.intervals, "intervals");
      const sleep = kind === "sleep_stage";
      const intervals = new Array<{ start: number; end: number; state: string }>(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        if (!isObject(r)) throw failAt("invalid_interval", "interval must be an object", i);
        if (!isUnixSeconds(r.start)) {
          throw failAt(tsCode(r.start, "invalid_interval"), "interval.start must be unix seconds", i);
        }
        if (!isUnixSeconds(r.end)) {
          throw failAt(tsCode(r.end, "invalid_interval"), "interval.end must be unix seconds", i);
        }
        if (r.end <= r.start) throw failAt("invalid_interval", "interval.end must be after start", i);
        const state = str(r.state, MAX_STATE_LENGTH);
        if (!state) throw failAt("invalid_interval", "interval.state is required", i);
        if (sleep && !includes(SLEEP_STATES, state)) {
          throw failAt("invalid_interval", `unknown sleep_stage state: ${state}`, i);
        }
        intervals[i] = { start: r.start, end: r.end, state };
      }
      return { ...common, shape, intervals };
    }

    case "point_events": {
      const raw = requireArray(s.events, "events");
      const events = new Array<{ t: number; label?: string }>(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        if (!isObject(r)) throw failAt("invalid_sample", "event must be an object", i);
        if (!isUnixSeconds(r.t)) throw failAt(tsCode(r.t, "invalid_sample"), "event.t must be unix seconds", i);
        const label = str(r.label, MAX_LABEL_LENGTH);
        events[i] = label === undefined ? { t: r.t } : { t: r.t, label };
      }
      return { ...common, shape, events };
    }

    case "categorical": {
      const raw = requireArray(s.buckets, "buckets");
      const buckets = new Array<{ label: string; weight: number }>(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const r = raw[i];
        if (!isObject(r)) throw failAt("invalid_sample", "bucket must be an object", i);
        const label = str(r.label, MAX_LABEL_LENGTH);
        if (!label) throw failAt("invalid_sample", "bucket.label is required", i);
        if (!isNum(r.weight) || r.weight < 0) {
          throw failAt("invalid_sample", "bucket.weight must be a non-negative number", i);
        }
        buckets[i] = { label, weight: r.weight };
      }
      return { ...common, shape, buckets };
    }
  }
}

// ---- canonicalisation -----------------------------------------------------

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Unlabelled first, then by label. */
function cmpLabel(a: string | undefined, b: string | undefined): number {
  if (a === undefined) return b === undefined ? 0 : -1;
  if (b === undefined) return 1;
  return cmpStr(a, b);
}

function canonicalTime(time: SignalTime): SignalTime {
  const out: SignalTime = { utc_offset_s: time.utc_offset_s };
  if (time.zone !== undefined) out.zone = time.zone;
  if (time.offset_changes !== undefined) {
    const sorted = time.offset_changes
      .map((c) => ({ t: c.t, utc_offset_s: c.utc_offset_s }))
      .sort((a, b) => a.t - b.t || a.utc_offset_s - b.utc_offset_s);
    // Keep only changes that change something: a repeated instant or a
    // "change" to the offset already in force carries no information.
    const kept: OffsetChange[] = [];
    let current = time.utc_offset_s;
    let lastT = -1;
    for (const c of sorted) {
      if (c.t === lastT || c.utc_offset_s === current) continue;
      kept.push(c);
      current = c.utc_offset_s;
      lastT = c.t;
    }
    out.offset_changes = kept;
  }
  return out;
}

/**
 * Deterministic canonical form, identical for any input order.
 *
 * - time_series: samples sorted by t; samples with equal t collapsed to
 *   their mean (summed in ascending value order, so the float result does
 *   not depend on input order), each collapsed sample counted as a duplicate.
 * - interval_series: sorted by (start, end, state); identical intervals
 *   removed (duplicates); where two overlap, the earlier one is clipped to
 *   end at the later start, and dropped if nothing is left (overlaps).
 * - point_events: sorted by (t, label); equal events are kept (two
 *   messages in one second are both real).
 * - categorical: sorted by label; equal labels merged by summing weights
 *   (duplicates).
 * - time.offset_changes: sorted by t, no-op changes removed.
 *
 * Idempotent; counts accumulate, so canonicalising a canonical signal
 * keeps the counts from the first pass.
 */
export function canonicalise(signal: SignalV1 | CanonicalSignalV1): CanonicalSignalV1 {
  const prior: CanonicalCounts =
    "canonical" in signal && signal.canonical
      ? signal.canonical
      : { duplicate_count: 0, overlap_count: 0 };
  let duplicate_count = prior.duplicate_count;
  let overlap_count = prior.overlap_count;
  const head = {
    schema_version: SCHEMA_VERSION,
    kind: signal.kind,
    source_class: signal.source_class,
    time: canonicalTime(signal.time),
  };

  switch (signal.shape) {
    case "time_series": {
      const sorted = signal.samples.slice().sort((a, b) => a.t - b.t || a.v - b.v);
      const samples: { t: number; v: number }[] = [];
      let i = 0;
      while (i < sorted.length) {
        const t = sorted[i].t;
        let sum = 0;
        let n = 0;
        while (i < sorted.length && sorted[i].t === t) {
          sum += sorted[i].v;
          n++;
          i++;
        }
        samples.push({ t, v: n === 1 ? sum : sum / n });
        duplicate_count += n - 1;
      }
      return {
        ...head,
        shape: "time_series",
        unit: signal.unit,
        samples,
        canonical: { duplicate_count, overlap_count },
      };
    }

    case "interval_series": {
      const sorted = signal.intervals
        .slice()
        .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.state, b.state));
      const kept: { start: number; end: number; state: string }[] = [];
      for (const cur of sorted) {
        const prev = kept[kept.length - 1];
        if (prev && prev.start === cur.start && prev.end === cur.end && prev.state === cur.state) {
          duplicate_count++;
          continue;
        }
        if (prev && prev.end > cur.start) {
          // Later start wins. Sorted by start, and every kept interval
          // ends at or before the next kept start, so only the last kept
          // one can overlap `cur`.
          overlap_count++;
          if (cur.start > prev.start) prev.end = cur.start;
          else kept.pop();
        }
        kept.push({ start: cur.start, end: cur.end, state: cur.state });
      }
      return {
        ...head,
        shape: "interval_series",
        intervals: kept,
        canonical: { duplicate_count, overlap_count },
      };
    }

    case "point_events": {
      const events = signal.events
        .map((e) => (e.label === undefined ? { t: e.t } : { t: e.t, label: e.label }))
        .sort((a, b) => a.t - b.t || cmpLabel(a.label, b.label));
      return {
        ...head,
        shape: "point_events",
        events,
        canonical: { duplicate_count, overlap_count },
      };
    }

    case "categorical": {
      const sorted = signal.buckets.slice().sort((a, b) => cmpStr(a.label, b.label) || a.weight - b.weight);
      const buckets: { label: string; weight: number }[] = [];
      for (const b of sorted) {
        const prev = buckets[buckets.length - 1];
        if (prev && prev.label === b.label) {
          prev.weight += b.weight;
          duplicate_count++;
        } else {
          buckets.push({ label: b.label, weight: b.weight });
        }
      }
      return {
        ...head,
        shape: "categorical",
        buckets,
        canonical: { duplicate_count, overlap_count },
      };
    }
  }
}

// ---- quality -------------------------------------------------------------

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const sorted = xs.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function gapThreshold(expected: number): number {
  return Math.max(GAP_FACTOR * expected, MIN_GAP_S);
}

function toBp(covered: number, span: number): number {
  if (span <= 0) return 0;
  return Math.max(0, Math.min(10_000, Math.round((covered / span) * 10_000)));
}

/** Window bounds and duration in seconds; null for categorical. */
function windowOf(c: CanonicalSignalV1): { start: number; end: number } | null {
  switch (c.shape) {
    case "time_series":
      return { start: c.samples[0].t, end: c.samples[c.samples.length - 1].t };
    case "point_events":
      return { start: c.events[0].t, end: c.events[c.events.length - 1].t };
    case "interval_series": {
      let end = c.intervals[0].end;
      for (const i of c.intervals) if (i.end > end) end = i.end;
      return { start: c.intervals[0].start, end };
    }
    case "categorical":
      return null;
  }
}

/**
 * Quality summary of a signal (canonicalised first).
 *
 * Instantaneous shapes (time_series, point_events): `expected_interval_s`
 * is the median successive delta; a delta above max(GAP_FACTOR x expected,
 * MIN_GAP_S) is a gap from the sample before it to the sample after it.
 * Each sample stands for one expected interval, so the window span is
 * (last - first + expected) and a gap contributes only the one interval
 * its leading sample stands for.
 *
 * interval_series: deltas are the uncovered stretches between successive
 * intervals (normally 0), gaps are those above the same threshold, and
 * coverage is the summed interval duration over (last end - first start).
 *
 * categorical: no time, so expected interval and coverage are null.
 */
export function quality(signal: SignalV1 | CanonicalSignalV1): SignalQuality {
  const c = canonicalise(signal);
  const flags: QualityFlag[] = [];
  const gaps: { start: number; end: number }[] = [];
  let expected: number | null = null;
  let coverage: number | null = null;

  if (c.shape === "time_series" || c.shape === "point_events") {
    const ts = c.shape === "time_series" ? c.samples.map((s) => s.t) : c.events.map((e) => e.t);
    const deltas = new Array<number>(Math.max(0, ts.length - 1));
    for (let i = 1; i < ts.length; i++) deltas[i - 1] = ts[i] - ts[i - 1];
    const exp = median(deltas);
    const threshold = gapThreshold(exp);
    let covered = ts.length ? exp : 0;
    for (let i = 0; i < deltas.length; i++) {
      if (deltas[i] > threshold) {
        gaps.push({ start: ts[i], end: ts[i + 1] });
        covered += exp;
      } else {
        covered += deltas[i];
      }
    }
    expected = exp;
    coverage = toBp(covered, ts.length ? ts[ts.length - 1] - ts[0] + exp : 0);
  } else if (c.shape === "interval_series") {
    const iv = c.intervals;
    const deltas = new Array<number>(Math.max(0, iv.length - 1));
    for (let i = 1; i < iv.length; i++) deltas[i - 1] = Math.max(0, iv[i].start - iv[i - 1].end);
    const exp = median(deltas);
    const threshold = gapThreshold(exp);
    for (let i = 0; i < deltas.length; i++) {
      if (deltas[i] > threshold) gaps.push({ start: iv[i].end, end: iv[i + 1].start });
    }
    let covered = 0;
    for (const i of iv) covered += i.end - i.start;
    const w = windowOf(c);
    expected = exp;
    coverage = toBp(covered, w ? w.end - w.start : 0);
  }

  let longest = 0;
  for (const g of gaps) if (g.end - g.start > longest) longest = g.end - g.start;

  if (c.shape === "time_series") {
    const range = KIND_RANGES[c.kind];
    if (range && Object.prototype.hasOwnProperty.call(KIND_RANGES, c.kind)) {
      for (const s of c.samples) {
        if (s.v < range.min || s.v > range.max) {
          flags.push("out_of_range");
          break;
        }
      }
    }
  }
  if (c.shape === "interval_series") {
    const first = c.intervals[0].state;
    if (c.intervals.every((i) => i.state === first)) flags.push("single_state");
  }
  if (c.shape === "categorical" && c.buckets.length === 1) flags.push("single_state");
  const w = windowOf(c);
  if (w && w.end - w.start < SHORT_WINDOW_S) flags.push("short_window");

  return {
    expected_interval_s: expected,
    gaps,
    gap_count: gaps.length,
    longest_gap_s: longest,
    duplicate_count: c.canonical.duplicate_count,
    overlap_count: c.canonical.overlap_count,
    coverage_bp: coverage,
    flags,
  };
}

// ---- window summary ------------------------------------------------------

export function durationBand(seconds: number): string {
  for (const b of DURATION_BANDS) {
    if (seconds >= b.min_s && seconds < b.max_s) return b.band;
  }
  return DURATION_BANDS[0].band; // negative: unreachable for a parsed signal
}

export function coverageBand(bp: number): CoverageBand {
  for (const b of COVERAGE_BANDS) if (bp >= b.min_bp) return b.band;
  return "sparse";
}

/**
 * The only part of a signal allowed to be stored as provenance (D4):
 * source class, kind, duration band, coverage band. No time, no zone,
 * no offset, no count. Built field by field so nothing else can leak in.
 */
export function windowSummary(signal: SignalV1 | CanonicalSignalV1): WindowSummary {
  const c = canonicalise(signal);
  const w = windowOf(c);
  const q = w ? quality(c) : null;
  return {
    source_class: c.source_class,
    kind: c.kind,
    duration_band: w ? durationBand(w.end - w.start) : null,
    coverage_band: q && q.coverage_bp !== null ? coverageBand(q.coverage_bp) : null,
  };
}
