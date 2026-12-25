/**
 * REL-205 (#72): between the connect adapter and the REL-206 (#50) picker.
 *
 * windowListToPicker turns the provider's window list into picker candidates and decides the
 * data state (nodevice is an adapter error; empty, stale, partial and timezone come from the
 * list). Coverage is not known until a window is read, so listed candidates carry NaN and the
 * picker says so. timeSeriesToSeries turns the one window that was read into the same Series
 * the import path gives, so /make/ hands both to one picker.
 */
import type { TimeSeriesV1 } from "../../src/signals/schema";
import { fromColumns } from "../make/window-segment";
import type { PickerInput, PickerStatus, Series, WindowCandidate } from "../make/window-types";
import type { ConnectWindow, WindowList } from "./adapter";

/** A list whose newest data ended more than this long ago is "not synced". */
export const STALE_AFTER_S = 36 * 3600;

export type ListState = Exclude<PickerStatus, "nodevice"> | "stale_all";

export function listState(list: WindowList, now_s: number): ListState {
  if (list.windows.length === 0) return "empty";
  if (list.newest_end_s !== null && now_s - list.newest_end_s > STALE_AFTER_S) return "stale_all";
  if (list.missing.length) return "partial";
  if (list.windows.some((w) => w.utc_offset_start_s !== w.utc_offset_end_s)) return "timezone";
  return "ok";
}

export function toCandidate(w: ConnectWindow, index: number): WindowCandidate {
  const sleep = w.kind === "sleep";
  return {
    id: w.id,
    label: sleep ? "Night" : "Workout",
    title: `${sleep ? "Night" : "Workout"} ${index}`,
    signal_kind: sleep ? "heart_rate" : "workout_heart_rate",
    start_s: w.start_s,
    end_s: w.end_s,
    utc_offset_start_s: w.utc_offset_start_s,
    utc_offset_end_s: w.utc_offset_end_s,
    zone: null,
    zone_source: "file",
    timed: true,
    sample_count: 0,
    coverage: Number.NaN,
    coverage_band: null,
    gap_count: 0,
    gap_seconds_total: 0,
    expected_interval_s: 0,
    quality: w.end_s - w.start_s < 15 * 60 ? "short" : "unread",
    state: "ok",
    i0: 0,
    i1: 0,
  };
}

export function windowListToPicker(list: WindowList, providerName: string, now_s: number): PickerInput {
  const state = listState(list, now_s);
  let n = 0, m = 0;
  const candidates = [...list.windows]
    .sort((a, b) => b.end_s - a.end_s)
    .map((w) => toCandidate(w, w.kind === "sleep" ? ++n : ++m));
  return {
    source_class: "connect",
    source_line: `${providerName} · read in this browser`,
    candidates,
    status: state === "stale_all" ? "stale" : state,
    missing: list.missing,
  };
}

/** The read window as a Series (typed arrays), offsets per sample from the signal's offset changes. */
export function timeSeriesToSeries(sig: TimeSeriesV1, deviceZone: string): Series {
  const n = sig.samples.length;
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
  const changes = sig.time.offset_changes ?? [];
  let ci = 0, off = sig.time.utc_offset_s;
  for (let i = 0; i < n; i++) {
    const s = sig.samples[i];
    while (ci < changes.length && changes[ci].t <= s.t) off = changes[ci++].utc_offset_s;
    t[i] = s.t; v[i] = s.v; offset[i] = off;
  }
  return fromColumns({ t, v, offset, n, timed: true }, { kind: sig.kind, unit: sig.unit, source_class: "connect", deviceZone });
}

/** Weekday and date of the newest data, in that window's own offset, for the stale state. */
export function newestDayWords(list: WindowList, locale = "en-GB"): string | null {
  if (list.newest_end_s === null) return null;
  const w = list.windows.find((x) => x.end_s === list.newest_end_s);
  const off = w ? w.utc_offset_end_s : 0;
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date((list.newest_end_s + off) * 1000));
}
