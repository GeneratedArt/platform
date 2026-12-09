/**
 * RecipeV1: the only input the image depends on besides style, engine
 * version and capture time (REL-304 #35).
 *
 *   { v: 1, points: number[] }   2..600 points, each in [0, 1], 16-bit.
 *
 * Canonical bytes: 0x01, uint16 BE point count, then each point as uint16 BE
 * of round(p × 65535). No times, units, device or provider label (D4).
 * REL-303 (#45) computes the kept number as an HMAC over these bytes and must
 * use `encodeRecipeV1` unchanged.
 */

export const RECIPE_VERSION = 1 as const;
export const MIN_POINTS = 2;
export const MAX_POINTS = 600;
export const Q = 65535;

export interface RecipeV1 { v: 1; points: number[] }

export class RecipeError extends Error {
  constructor(public code: "recipe_version" | "recipe_points" | "recipe_value" | "recipe_bytes", message: string) {
    super(message);
    this.name = "RecipeError";
  }
}

/** Quantise to the 16-bit grid so a decoded recipe equals the original. */
export function quantise(p: number): number {
  return Math.round(Math.max(0, Math.min(1, p)) * Q) / Q;
}

export function validateRecipeV1(r: unknown): RecipeV1 {
  if (!r || typeof r !== "object") throw new RecipeError("recipe_version", "recipe must be an object");
  const o = r as { v?: unknown; points?: unknown };
  if (o.v !== 1) throw new RecipeError("recipe_version", "recipe.v must be 1");
  if (!Array.isArray(o.points)) throw new RecipeError("recipe_points", "recipe.points must be an array");
  const n = o.points.length;
  if (n < MIN_POINTS || n > MAX_POINTS) throw new RecipeError("recipe_points", `recipe needs ${MIN_POINTS}..${MAX_POINTS} points, got ${n}`);
  for (let i = 0; i < n; i++) {
    const p = o.points[i];
    if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) throw new RecipeError("recipe_value", `point ${i} is not a number in [0, 1]`);
  }
  return { v: 1, points: (o.points as number[]).map(quantise) };
}

export function encodeRecipeV1(r: RecipeV1): Uint8Array {
  const { points } = validateRecipeV1(r);
  const out = new Uint8Array(3 + points.length * 2);
  out[0] = RECIPE_VERSION;
  out[1] = (points.length >>> 8) & 0xff;
  out[2] = points.length & 0xff;
  for (let i = 0; i < points.length; i++) {
    const q = Math.round(points[i] * Q);
    out[3 + i * 2] = (q >>> 8) & 0xff;
    out[4 + i * 2] = q & 0xff;
  }
  return out;
}

export function decodeRecipeV1(bytes: Uint8Array): RecipeV1 {
  if (bytes.length < 3 || bytes[0] !== RECIPE_VERSION) throw new RecipeError("recipe_bytes", "not a v1 recipe");
  const n = (bytes[1] << 8) | bytes[2];
  if (n < MIN_POINTS || n > MAX_POINTS || bytes.length !== 3 + n * 2) throw new RecipeError("recipe_bytes", "recipe length does not match its count");
  const points: number[] = new Array(n);
  for (let i = 0; i < n; i++) points[i] = ((bytes[3 + i * 2] << 8) | bytes[4 + i * 2]) / Q;
  return { v: 1, points };
}

/**
 * Today's `normalise` (make.ts:82-91), made deterministic and exact:
 * mean-downsample to ≤ 600 points, scale between the 2nd and 98th
 * percentile, clamp, quantise. Returns null when the series is flat or has
 * fewer than two finite values.
 */
export function recipeFromValues(values: ArrayLike<number>): RecipeV1 | null {
  const v: number[] = [];
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) v.push(values[i]);
  if (v.length < 2) return null;
  const step = Math.max(1, Math.ceil(v.length / MAX_POINTS));
  const ds: number[] = [];
  for (let i = 0; i < v.length; i += step) {
    let s = 0, c = 0;
    for (let k = i; k < Math.min(v.length, i + step); k++) { s += v[k]; c++; }
    ds.push(s / c);
  }
  if (ds.length < MIN_POINTS) return null;
  const sorted = ds.slice().sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  if (!(hi > lo)) return null;
  return { v: 1, points: ds.map((x) => quantise((x - lo) / (hi - lo))) };
}

/** Sleep-stage level table; part of engine version 1. */
export const STATE_LEVEL_V1: Readonly<Record<string, number>> = Object.freeze({
  awake: 1, restless: 0.85, light: 0.6, asleep: 0.5, rem: 0.4, deep: 0.15, unknown: 0,
});

/** Canonical series shapes accepted (structural subset of SignalV1, REL-301 #34). */
export type CanonicalSeries =
  | { shape: "time_series"; samples: ArrayLike<{ t: number; v: number }> }
  | { shape: "interval_series"; intervals: ArrayLike<{ start: number; end: number; state: string }> };

/**
 * time_series → values in canonical order through `recipeFromValues`;
 * interval_series → state level sampled at 600 evenly spaced positions.
 */
export function recipeFromSignal(series: CanonicalSeries): RecipeV1 | null {
  if (series.shape === "time_series") {
    const vals = new Float64Array(series.samples.length);
    for (let i = 0; i < series.samples.length; i++) vals[i] = series.samples[i].v;
    return recipeFromValues(vals);
  }
  const iv = series.intervals;
  if (iv.length === 0) return null;
  let start = Infinity, end = -Infinity;
  for (let i = 0; i < iv.length; i++) { if (iv[i].start < start) start = iv[i].start; if (iv[i].end > end) end = iv[i].end; }
  if (!(end > start)) return null;
  const points: number[] = new Array(MAX_POINTS);
  let j = 0;
  for (let k = 0; k < MAX_POINTS; k++) {
    const t = start + ((k + 0.5) / MAX_POINTS) * (end - start);
    while (j < iv.length - 1 && iv[j].end <= t) j++;
    const hit = iv[j].start <= t && t < iv[j].end;
    points[k] = quantise(hit ? STATE_LEVEL_V1[iv[j].state] ?? 0 : 0);
  }
  return { v: 1, points };
}
