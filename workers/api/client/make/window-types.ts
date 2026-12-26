/**
 * Types for the window picker (REL-206, #50). Built on the REL-301 (#34) schema v1 types;
 * the shared types are imported, not redefined.
 *
 * Everything here is memory-only. Window times, offsets and zones never leave the page:
 * after Continue only the recipe and the D4 summary (source class, kind, duration band,
 * coverage band) are kept.
 */
import type { CoverageBand, IntervalSeriesV1, SourceClass } from "../../src/signals/schema";

export type { CoverageBand, IntervalSeriesV1, SourceClass };

/**
 * A time series held in typed arrays so a 5-million-row import stays bounded.
 * Sorted by `t` ascending, duplicates removed (see `fromColumns`).
 */
export interface Series {
  kind: string;
  unit: string;
  source_class: SourceClass;
  /** Unix seconds, ascending. For an untimed file: row index (then `timed` is false). */
  t: Float64Array;
  v: Float64Array;
  /** UTC offset in seconds at each sample. */
  offset_s: Int32Array;
  /** IANA zone used to label times, or null. */
  zone: string | null;
  /**
   * Where the times' zone came from:
   * "file": offsets were written in the file (zone name not given unless `zone` is set by the source);
   * "device": the file gave wall-clock times only, read in this device's zone (`zone`);
   * "none": the file has no time column.
   */
  zone_source: "file" | "device" | "none";
  timed: boolean;
  /** Samples dropped as exact duplicates of an earlier timestamp. */
  duplicate_count: number;
}

export type CandidateState = "ok" | "partial" | "stale" | "empty";
export type CandidateLabel = "Night" | "Workout" | "Segment" | "Whole file";

export interface WindowCandidate {
  /** Index-based, never derived from data. */
  id: string;
  label: CandidateLabel;
  /** "Night 2", "Segment 3", "Whole file". */
  title: string;
  signal_kind: string;
  start_s: number;
  end_s: number;
  utc_offset_start_s: number;
  utc_offset_end_s: number;
  zone: string | null;
  zone_source: Series["zone_source"];
  timed: boolean;
  sample_count: number;
  /** 0..1, computed with the REL-301 v1 rule (gap = max(3 × median interval, 60 s)). */
  coverage: number;
  /** null for a connect window listed but not read yet (coverage is NaN then). */
  coverage_band: CoverageBand | null;
  gap_count: number;
  gap_seconds_total: number;
  expected_interval_s: number;
  /** `unread`: a connect window listed but not read yet. */
  quality: "steady" | "out_of_range" | "short" | "unread";
  state: CandidateState;
  /** Why the candidate cannot be chosen, for `empty` and `stale`. */
  reason?: string;
  /** Sample index range [i0, i1) in the series; interval index range for interval input. */
  i0: number;
  i1: number;
}

export interface WindowSelection {
  candidate_id: string;
  trim_start_s: number;
  trim_end_s: number;
}

/** Picker status from the source: import gives `ok`; connect may give the others. */
export type PickerStatus = "ok" | "nodevice" | "empty" | "partial" | "stale" | "timezone";

export interface PickerInput {
  source_class: SourceClass;
  /** Line under the heading naming the source, e.g. "synthetic-night.csv · read in this browser". */
  source_line: string;
  candidates: WindowCandidate[];
  status: PickerStatus;
  /** For `stale`: last sync in words, e.g. "2 days ago". */
  last_sync_words?: string;
  /** Connect: what the visitor did not allow to be listed, so the picker can say what is absent. */
  missing?: ("sleep" | "exercise")[];
  /** Runs dropped for having fewer than 8 samples. */
  dropped_runs?: number;
}
