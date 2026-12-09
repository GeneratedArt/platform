/**
 * Google Health v4 → signal schema v1 (REL-204 #71). Pure; runs in the browser.
 *
 * - Times: physical time (RFC 3339) → unix seconds; offsets "−14400s" → −14400.
 * - Zone is never set: the API gives civil time and an offset, not a zone name.
 * - Sleep stages → interval_series (STAGES: awake/light/deep/rem; CLASSIC: awake/restless/asleep).
 * - Heart-rate roll-ups → time_series of the window averages; empty windows stay gaps;
 *   pages may arrive newest first and overlap: output is ascending with no duplicate.
 * - An offset change inside a window is recorded as time.offset_changes.
 */
import { parseSignalV1, type IntervalSeriesV1, type TimeSeriesV1 } from "../../src/signals/schema";

export interface GSessionInterval { startTime: string; endTime: string; startUtcOffset: string; endUtcOffset: string }
export interface GSleepStage { type: string; startTime: string; endTime: string; startUtcOffset: string; endUtcOffset: string }
export interface GSleep { interval: GSessionInterval; type?: string; stages?: GSleepStage[]; metadata?: { stagesStatus?: string; nap?: boolean; mainSleep?: boolean; processed?: boolean } }
export interface GExercise { interval: GSessionInterval; exerciseType?: string }
export interface GRollup { startTime: string; endTime: string; heartRate?: { beatsPerMinuteAvg?: number; beatsPerMinuteMin?: number; beatsPerMinuteMax?: number } }

export function parseOffset(s: string): number {
  const m = /^(-?\d{1,6})(?:\.0+)?s$/.exec(String(s ?? ""));
  if (!m) throw new Error("invalid_offset");
  return Number(m[1]);
}

export function parseTime(s: string): number {
  const ms = Date.parse(String(s ?? ""));
  if (!Number.isFinite(ms)) throw new Error("invalid_time");
  return Math.floor(ms / 1000);
}

const STAGE_STATE: Record<string, string> = { AWAKE: "awake", LIGHT: "light", DEEP: "deep", REM: "rem", ASLEEP: "asleep", RESTLESS: "restless" };

/** True when the session's stages can be drawn (status SUCCEEDED, or no status and stages present). */
export function stagesUsable(sleep: GSleep): boolean {
  const st = sleep.metadata?.stagesStatus;
  if (st && st !== "SUCCEEDED") return false;
  return (sleep.stages?.length ?? 0) > 0;
}

export function sleepType(sleep: GSleep): "classic" | "stages" | "unknown" {
  return sleep.type === "CLASSIC" ? "classic" : sleep.type === "STAGES" ? "stages" : "unknown";
}

/** Offset changes inside [start, end): where consecutive stages (or the session ends) change offset. */
function offsetChanges(interval: GSessionInterval, stages: GSleepStage[] | undefined): { t: number; utc_offset_s: number }[] {
  const startOff = parseOffset(interval.startUtcOffset);
  const endOff = parseOffset(interval.endUtcOffset);
  const out: { t: number; utc_offset_s: number }[] = [];
  let cur = startOff;
  for (const s of [...(stages ?? [])].sort((a, b) => parseTime(a.startTime) - parseTime(b.startTime))) {
    const o = parseOffset(s.startUtcOffset);
    if (o !== cur) { out.push({ t: parseTime(s.startTime), utc_offset_s: o }); cur = o; }
  }
  // No stage marks it: the change happened somewhere inside; record it at the end of the window.
  if (cur !== endOff) out.push({ t: parseTime(interval.endTime), utc_offset_s: endOff });
  return out;
}

export function sleepToStages(sleep: GSleep): IntervalSeriesV1 {
  const intervals = (sleep.stages ?? [])
    .filter((s) => STAGE_STATE[s.type])
    .map((s) => ({ start: parseTime(s.startTime), end: parseTime(s.endTime), state: STAGE_STATE[s.type] }));
  const changes = offsetChanges(sleep.interval, sleep.stages);
  return parseSignalV1(
    {
      schema_version: 1,
      shape: "interval_series",
      kind: "sleep_stage",
      source_class: "connect",
      time: { utc_offset_s: parseOffset(sleep.interval.startUtcOffset), ...(changes.length ? { offset_changes: changes } : {}) },
      intervals,
    },
    { path: "connect" },
  ) as IntervalSeriesV1;
}

/**
 * Roll-up pages (any order, possibly overlapping) → ascending time_series. A roll-up window
 * without a heart-rate average is a gap, not a zero.
 */
export function rollupsToHeartRate(pages: GRollup[][], interval: GSessionInterval, kind: "heart_rate" | "workout_heart_rate", stages?: GSleepStage[]): TimeSeriesV1 {
  const byT = new Map<number, number>();
  for (const page of pages) {
    for (const r of page) {
      const v = r.heartRate?.beatsPerMinuteAvg;
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      byT.set(parseTime(r.startTime), Math.round(v * 10) / 10);
    }
  }
  const samples = [...byT].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
  const changes = offsetChanges(interval, stages);
  return parseSignalV1(
    {
      schema_version: 1,
      shape: "time_series",
      kind,
      unit: "count/min",
      source_class: "connect",
      time: { utc_offset_s: parseOffset(interval.startUtcOffset), ...(changes.length ? { offset_changes: changes } : {}) },
      samples,
    },
    { path: "connect" },
  ) as TimeSeriesV1;
}

/** Roll-up window for a range: clamp(floor(duration / 1200), 5, 60) seconds, so one page holds it. */
export function rollupWindowSeconds(durationS: number): number {
  return Math.max(5, Math.min(60, Math.floor(durationS / 1200)));
}
