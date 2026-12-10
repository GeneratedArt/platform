/**
 * Google Health v4 browser adapter (REL-204 #71).
 *
 * Reads straight from health.googleapis.com with the one-shot token; nothing it reads goes
 * to our API. Calls made: dataPoints.list for `sleep` and `exercise` (page size 25, the
 * provider maximum for both; nextPageToken is followed for up to LIST_PAGES pages per type, so a
 * 14-day list holds up to 100 of each) and dataPoints.rollUp for `heart-rate`. Never: the raw heart-rate list, TCX export,
 * getIdentity, any write, subscriber or webhook method.
 *
 * Errors: 401 → reauth (token and everything read are dropped; never refreshed, never retried
 * with the same token); 400 FAILED_PRECONDITION → no_device; 403 → scope_missing; 429 → up to
 * 3 retries with exponential backoff, then rate_limited; anything else → provider_error.
 * Budget: at most 6 provider requests per window read.
 */
import { ConnectError, type BrowserAdapter, type ConnectWindow, type WindowList, type WindowRead } from "./adapter";
import { parseOffset, parseTime, rollupsToHeartRate, rollupWindowSeconds, sleepToStages, sleepType, stagesUsable, type GExercise, type GRollup, type GSleep } from "./mapV1";

export const READ_BUDGET = 6;
export const MAX_RETRIES_429 = 3;
const LIST_DAYS = 14;
export const LIST_PAGES = 4;

export interface GoogleHealthOptions {
  apiBase: string;
  fetch?: typeof fetch;
  /** Backoff sleep; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called on 401 so the page can show the expired state with Reconnect. */
  onReauth?: () => void;
}

export function createGoogleHealthAdapter(opts: GoogleHealthOptions): BrowserAdapter & { requestLog: string[] } {
  const base = opts.apiBase.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  let controller: AbortController | null = null;
  // Raw provider sessions for the current list, keyed by our index-based id. Memory only.
  let raw = new Map<string, GSleep | GExercise>();
  const requestLog: string[] = [];

  const clear = () => { raw = new Map(); };
  if (typeof addEventListener === "function") addEventListener("pagehide", () => { controller?.abort(); clear(); });

  async function call(token: string, method: "GET" | "POST", path: string, body: unknown, signal: AbortSignal, budget: { left: number }): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      if (budget.left <= 0) throw new ConnectError("rate_limited");
      budget.left--;
      requestLog.push(`${method} ${path.split("?")[0]}`);
      let res: Response;
      try {
        res = await doFetch(base + path, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
        });
      } catch (e) {
        if (signal.aborted) throw new ConnectError("aborted");
        throw new ConnectError("provider_error");
      }
      if (res.ok) return res.json();
      if (res.status === 401) {
        clear();
        opts.onReauth?.();
        throw new ConnectError("reauth");
      }
      if (res.status === 429) {
        if (attempt >= MAX_RETRIES_429) throw new ConnectError("rate_limited");
        await sleep(500 * 2 ** attempt);
        continue;
      }
      const err = ((await res.json().catch(() => null)) as { error?: { status?: string } } | null)?.error;
      if (res.status === 400 && err?.status === "FAILED_PRECONDITION") throw new ConnectError("no_device");
      if (res.status === 403) throw new ConnectError("scope_missing");
      throw new ConnectError("provider_error");
    }
  }

  const civilDate = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

  return {
    key: "google_health",
    requestLog,

    async listWindows(token, signal) {
      controller = new AbortController();
      const sig = signal ?? controller.signal;
      clear();
      const since = civilDate(now() - LIST_DAYS * 86400);
      const missing: WindowList["missing"] = [];
      const budget = { left: 2 * (LIST_PAGES + MAX_RETRIES_429) };
      const list = async (type: "sleep" | "exercise") => {
        const field = type === "sleep" ? "sleep.interval.civil_end_time" : "exercise.interval.civil_start_time";
        const out: { sleep?: GSleep; exercise?: GExercise }[] = [];
        let pageToken: string | undefined;
        try {
          for (let page = 0; page < LIST_PAGES; page++) {
            const q = new URLSearchParams({ pageSize: "25", filter: `${field} >= "${since}"`, ...(pageToken ? { pageToken } : {}) });
            const r = (await call(token, "GET", `/users/me/dataTypes/${type}/dataPoints?${q}`, null, sig, budget)) as { dataPoints?: { sleep?: GSleep; exercise?: GExercise }[]; nextPageToken?: string };
            out.push(...(r.dataPoints ?? []));
            pageToken = r.nextPageToken || undefined;
            if (!pageToken) break;
          }
          return out;
        } catch (e) {
          if (e instanceof ConnectError && e.code === "scope_missing") { missing.push(type); return []; }
          throw e;
        }
      };
      const sleeps = await list("sleep");
      const exercises = await list("exercise");
      if (missing.length === 2) throw new ConnectError("scope_missing");
      const windows: ConnectWindow[] = [];
      const ss = sleeps.map((d) => d.sleep).filter((s): s is GSleep => !!s?.interval).sort((a, b) => parseTime(a.interval.startTime) - parseTime(b.interval.startTime));
      ss.forEach((s, i) => {
        const id = `n${i + 1}`;
        raw.set(id, s);
        windows.push({ id, kind: "sleep", start_s: parseTime(s.interval.startTime), end_s: parseTime(s.interval.endTime), utc_offset_start_s: parseOffset(s.interval.startUtcOffset), utc_offset_end_s: parseOffset(s.interval.endUtcOffset), sleep_type: sleepType(s), stages_usable: stagesUsable(s) });
      });
      const es = exercises.map((d) => d.exercise).filter((x): x is GExercise => !!x?.interval).sort((a, b) => parseTime(a.interval.startTime) - parseTime(b.interval.startTime));
      es.forEach((x, i) => {
        const id = `w${i + 1}`;
        raw.set(id, x); // exerciseMetadata.hasGps is never read
        windows.push({ id, kind: "workout", start_s: parseTime(x.interval.startTime), end_s: parseTime(x.interval.endTime), utc_offset_start_s: parseOffset(x.interval.startUtcOffset), utc_offset_end_s: parseOffset(x.interval.endUtcOffset) });
      });
      windows.sort((a, b) => a.start_s - b.start_s);
      const newest = windows.reduce<number | null>((m, w) => (m === null || w.end_s > m ? w.end_s : m), null);
      return { windows, newest_end_s: newest, missing };
    },

    async readWindow(token, w, signal) {
      controller = new AbortController();
      const sig = signal ?? controller.signal;
      const src = raw.get(w.id);
      if (!src) throw new ConnectError("provider_error");
      const budget = { left: READ_BUDGET };
      const win = rollupWindowSeconds(w.end_s - w.start_s);
      const pages: GRollup[][] = [];
      let pageToken: string | undefined;
      try {
        do {
          const body = { range: { startTime: new Date(w.start_s * 1000).toISOString(), endTime: new Date(w.end_s * 1000).toISOString() }, windowSize: `${win}s`, pageSize: 1440, ...(pageToken ? { pageToken } : {}) };
          const r = (await call(token, "POST", "/users/me/dataTypes/heart-rate/dataPoints:rollUp", body, sig, budget)) as { rollupDataPoints?: GRollup[]; nextPageToken?: string };
          pages.push(r.rollupDataPoints ?? []);
          pageToken = r.nextPageToken || undefined;
        } while (pageToken);
      } finally {
        if (budget.left < 0) budget.left = 0;
      }
      const sleepSrc = w.kind === "sleep" ? (src as GSleep) : null;
      const usable = !!sleepSrc && stagesUsable(sleepSrc);
      const heart = rollupsToHeartRate(pages, src.interval, w.kind === "sleep" ? "heart_rate" : "workout_heart_rate", sleepSrc?.stages);
      const out: WindowRead = {
        heart_rate: heart,
        stages: usable ? sleepToStages(sleepSrc!) : null,
        flags: sleepSrc && !usable ? ["stages_unavailable"] : [],
        requests: READ_BUDGET - budget.left,
      };
      clear(); // the raw responses are dropped once a window has been read
      return out;
    },

    abort() {
      controller?.abort();
      clear();
    },
  };
}
