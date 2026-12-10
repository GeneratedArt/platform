/**
 * Browser-side provider adapter interface (REL-204 #71, shared with REL-205 #72).
 *
 * The one-shot access token is only ever a function argument (and, inside an adapter, a
 * module variable cleared on read, abort, 401 and pagehide). It is never written to
 * localStorage, sessionStorage, IndexedDB or a cookie, and never sent to our API.
 */
import type { IntervalSeriesV1, TimeSeriesV1 } from "../../src/signals/schema";

export type ConnectErrorCode = "reauth" | "no_device" | "scope_missing" | "rate_limited" | "provider_error" | "aborted" | "timeout";

export class ConnectError extends Error {
  constructor(public code: ConnectErrorCode, public detail?: { scope?: "sleep" | "exercise" | "heart_rate" }) {
    super(code);
  }
}

/** One night or workout as listed by the provider; times in unix seconds. */
export interface ConnectWindow {
  /** Index-based id ("n1", "w2"), never the provider's data point name. */
  id: string;
  kind: "sleep" | "workout";
  start_s: number;
  end_s: number;
  utc_offset_start_s: number;
  utc_offset_end_s: number;
  /** For sleep: the sleep type and whether stages are usable. */
  sleep_type?: "classic" | "stages" | "unknown";
  stages_usable?: boolean;
}

export interface WindowList {
  windows: ConnectWindow[];
  /** End of the newest data point seen, for the stale state ("Newest data …"). */
  newest_end_s: number | null;
  /** Which lists could not be read for lack of a scope (partial grant). */
  missing: ("sleep" | "exercise")[];
}

export interface WindowRead {
  /** Heart rate for the window (rolled up), schema v1. */
  heart_rate: TimeSeriesV1;
  /** Sleep stages for a night when usable, schema v1. */
  stages: IntervalSeriesV1 | null;
  /** Adapter-level flags shown with the window. */
  flags: ("stages_unavailable")[];
  /** Provider requests made for this read (budget: 6). */
  requests: number;
}

export interface BrowserAdapter {
  key: string;
  listWindows(token: string, signal?: AbortSignal): Promise<WindowList>;
  readWindow(token: string, window: ConnectWindow, signal?: AbortSignal): Promise<WindowRead>;
  abort(): void;
}
