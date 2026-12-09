// Seeded generator for every signal fixture (REL-301, #34).
//
// No recorded or real data, per the REL-003 (#24) rule: every value here
// comes from a fixed seed through mulberry32, so a fixture is identical
// on every run and every machine, and is generated at test time rather
// than committed as JSON.

/** Synthetic epoch for fixtures: 2026-01-05T00:00:00Z (Unix seconds). */
export const T0 = 1_767_571_200;

/** mulberry32: small, fast, deterministic 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle of a copy, driven by `seed`. */
export function shuffled(items, seed) {
  const rand = mulberry32(seed);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/** Common SignalV1 envelope fields. */
export function envelope({
  shape,
  kind,
  source_class = "import",
  utc_offset_s = 0,
  zone,
  offset_changes,
} = {}) {
  const time = { utc_offset_s };
  if (zone !== undefined) time.zone = zone;
  if (offset_changes !== undefined) time.offset_changes = offset_changes;
  return { schema_version: 1, shape, kind, source_class, time };
}

/**
 * A heart-rate-like time series: `count` samples every `intervalS` seconds
 * from `start`, values a slow wave plus seeded noise, rounded to 0.1.
 * `removeBlock: {from, count}` drops `count` samples starting at index `from`.
 */
export function heartRateSeries({
  seed = 1,
  start = T0,
  count = 480,
  intervalS = 60,
  removeBlock,
  kind = "heart_rate",
  source_class = "import",
  unit = "bpm",
  ...time
} = {}) {
  const rand = mulberry32(seed);
  const samples = [];
  for (let i = 0; i < count; i++) {
    const v = 62 + 8 * Math.sin(i / 40) + (rand() - 0.5) * 6;
    if (removeBlock && i >= removeBlock.from && i < removeBlock.from + removeBlock.count) continue;
    samples.push({ t: start + i * intervalS, v: Math.round(v * 10) / 10 });
  }
  return { ...envelope({ shape: "time_series", kind, source_class, ...time }), unit, samples };
}

/**
 * Add `duplicates` extra samples that reuse the timestamps of distinct,
 * seeded indices of `series.samples`, each with a different value.
 */
export function withDuplicateTimestamps(series, { duplicates, seed = 7 }) {
  const picks = shuffled(
    series.samples.map((_, i) => i),
    seed,
  ).slice(0, duplicates);
  const rand = mulberry32(seed + 1);
  const extra = picks.map((i) => ({
    t: series.samples[i].t,
    v: Math.round((series.samples[i].v + 1 + rand() * 5) * 10) / 10,
  }));
  return { ...series, samples: [...series.samples, ...extra] };
}

/** A night of sleep stages: back-to-back intervals of 10-40 minutes. */
export function sleepNight({ seed = 3, start = T0, count = 20, source_class = "import", ...time } = {}) {
  const rand = mulberry32(seed);
  const states = ["light", "deep", "rem", "awake"];
  const intervals = [];
  let t = start;
  for (let i = 0; i < count; i++) {
    const len = 600 + Math.floor(rand() * 1800);
    intervals.push({ start: t, end: t + len, state: states[Math.floor(rand() * states.length)] });
    t += len;
  }
  return { ...envelope({ shape: "interval_series", kind: "sleep_stage", source_class, ...time }), intervals };
}

/** Point events at seeded, irregular times. */
export function pointEvents({ seed = 5, start = T0, count = 30, ...time } = {}) {
  const rand = mulberry32(seed);
  const events = [];
  let t = start;
  for (let i = 0; i < count; i++) {
    t += 30 + Math.floor(rand() * 600);
    events.push(rand() < 0.5 ? { t } : { t, label: `item ${Math.floor(rand() * 10)}` });
  }
  return { ...envelope({ shape: "point_events", kind: "play_event", ...time }), events };
}

/** A categorical distribution of `count` seeded buckets. */
export function categoricalBuckets({ seed = 9, count = 6, ...time } = {}) {
  const rand = mulberry32(seed);
  const buckets = [];
  for (let i = 0; i < count; i++) {
    buckets.push({ label: `label ${i}`, weight: Math.round(rand() * 1000) / 10 });
  }
  return { ...envelope({ shape: "categorical", kind: "genre", ...time }), buckets };
}

/** A synthetic spatial trace, used only to prove it is rejected. */
export function spatialTrace({ seed = 11, start = T0, count = 10, ...time } = {}) {
  const rand = mulberry32(seed);
  const points = [];
  for (let i = 0; i < count; i++) {
    points.push({ t: start + i * 30, lat: rand() * 10, lon: rand() * 10 });
  }
  return { ...envelope({ shape: "spatial_trace", kind: "run", ...time }), points };
}

/** A large seeded time series at 1 s spacing, for the argument-limit tests. */
export function largeSeries({ count = 2_000_000, start = T0, seed = 13 } = {}) {
  const rand = mulberry32(seed);
  const samples = new Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = { t: start + i, v: 60 + ((rand() * 400) | 0) / 10 };
  }
  return { ...envelope({ shape: "time_series", kind: "heart_rate" }), unit: "bpm", samples };
}
