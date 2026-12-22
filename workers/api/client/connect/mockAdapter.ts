/**
 * Browser adapter for the REL-203 (#70) built-in mock provider (REL-205 #72). Same interface
 * as the Google Health adapter (adapter.ts); only active where the API lists `mock`
 * (CONNECT_MOCK=1, never production). Everything it reads is synthetic.
 *
 * `data` picks the mock's data scenario (ok, no_device, empty, partial_data, stale, timezone,
 * revoked_401, rate_limited). The token is only a function argument.
 */
import { parseSignalV1, type TimeSeriesV1 } from "../../src/signals/schema";
import { ConnectError, type BrowserAdapter, type ConnectWindow, type WindowList, type WindowRead } from "./adapter";

interface MockWindow { id: string; kind: "sleep" | "workout"; start: number; end: number; utc_offset_s: number; zone: string; offset_changes?: { t: number; utc_offset_s: number }[] }

export interface MockAdapterOptions {
  /** The mock provider's base, as POST /v1/connect/mock/token returns it in api_base. */
  apiBase: string;
  data?: string;
  /** Scope keys the token was granted (POST /token scopes_granted); unset = all. */
  granted?: string[];
  fetch?: typeof fetch;
}

function toError(status: number): ConnectError {
  if (status === 401) return new ConnectError("reauth");
  if (status === 400) return new ConnectError("no_device");
  if (status === 429) return new ConnectError("rate_limited");
  if (status === 403) return new ConnectError("scope_missing");
  return new ConnectError("provider_error");
}

export function toConnectWindow(w: MockWindow): ConnectWindow {
  const last = w.offset_changes?.length ? w.offset_changes[w.offset_changes.length - 1].utc_offset_s : w.utc_offset_s;
  return {
    id: w.id,
    kind: w.kind,
    start_s: w.start,
    end_s: w.end,
    utc_offset_start_s: w.utc_offset_s,
    utc_offset_end_s: last,
    ...(w.kind === "sleep" ? { sleep_type: "unknown" as const, stages_usable: false } : {}),
  };
}

export function createMockAdapter(o: MockAdapterOptions): BrowserAdapter {
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = o.apiBase.replace(/\/+$/, "");
  const q = o.data && o.data !== "ok" ? `?data=${encodeURIComponent(o.data)}` : "";
  let ctl: AbortController | null = null;

  async function get(path: string, token: string, signal?: AbortSignal): Promise<any> {
    ctl = new AbortController();
    const onAbort = () => ctl?.abort();
    signal?.addEventListener("abort", onAbort);
    try {
      const res = await doFetch(`${base}${path}${q}`, { headers: { authorization: `Bearer ${token}` }, signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!res.ok) throw toError(res.status);
      return await res.json();
    } catch (e) {
      if (e instanceof ConnectError) throw e;
      if (ctl.signal.aborted) throw new ConnectError("aborted");
      throw new ConnectError("provider_error");
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    key: "mock",
    async listWindows(token, signal): Promise<WindowList> {
      const j = (await get("/windows", token, signal)) as { windows: MockWindow[]; last_sync?: number };
      const g = o.granted;
      const missing: ("sleep" | "exercise")[] = [];
      if (g && !g.includes("sleep")) missing.push("sleep");
      if (g && !g.includes("activity")) missing.push("exercise");
      const windows = j.windows
        .filter((w) => !(w.kind === "sleep" && missing.includes("sleep")) && !(w.kind === "workout" && missing.includes("exercise")))
        .map(toConnectWindow);
      const newest = windows.reduce<number | null>((m, w) => (m === null || w.end_s > m ? w.end_s : m), null);
      return { windows, newest_end_s: newest, missing };
    },
    async readWindow(token, window, signal): Promise<WindowRead> {
      const j = (await get(`/windows/${encodeURIComponent(window.id)}`, token, signal)) as { window: MockWindow; samples: { t: number; v: number }[] };
      const changes = j.window.offset_changes ?? [];
      const heart_rate = parseSignalV1(
        {
          schema_version: 1,
          shape: "time_series",
          kind: window.kind === "sleep" ? "heart_rate" : "workout_heart_rate",
          unit: "count/min",
          source_class: "connect",
          time: { utc_offset_s: j.window.utc_offset_s, ...(changes.length ? { offset_changes: changes } : {}) },
          samples: j.samples,
        },
        { path: "connect" },
      ) as TimeSeriesV1;
      return { heart_rate, stages: null, flags: window.kind === "sleep" ? ["stages_unavailable"] : [], requests: 1 };
    },
    abort() { ctl?.abort(); },
  };
}
