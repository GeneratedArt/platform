/**
 * Apple Health export parser (REL-209b, #75), built to the layout the synthetic generator
 * uses (scripts/fixtures/apple-export-fixture.mjs). That layout is grade B/C until the owner's
 * structure report from #30 confirms it; the names this file depends on are listed in
 * APPLE_ASSUMPTIONS so the check is one diff when the report lands.
 *
 * Two streaming passes over export.xml, never the whole file in memory:
 *   1. indexExport: nights (from sleep records) and workouts, with boundaries, UTC offsets
 *      and sleep-state minutes. Heart-rate records are only counted.
 *   2. extractHeartRate: the heart-rate readings of one chosen window, as Series columns.
 * Memory held is the index (a few numbers per night or workout) plus the chosen window.
 * Nothing here reads names, devices, notes or any type outside heart rate and sleep.
 */
import { AppleError, entryStream, mainEntry, readDirectory } from "./zip";

export const APPLE_ASSUMPTIONS = {
  mainEntry: "<folder>/export.xml",
  heartRate: "HKQuantityTypeIdentifierHeartRate",
  sleep: "HKCategoryTypeIdentifierSleepAnalysis",
  workout: "Workout",
  dateForm: "YYYY-MM-DD hh:mm:ss ±hhmm",
  verified: false, // flips only with the owner's #30 report
} as const;

export type SleepState = "in_bed" | "asleep_unspecified" | "core" | "deep" | "rem" | "awake";

/** Sleep values, including iOS 16's AsleepUnspecified and the legacy Asleep (both "asleep, stage unknown"). */
export function sleepState(value: string): SleepState | null {
  switch (value) {
    case "HKCategoryValueSleepAnalysisInBed": return "in_bed";
    case "HKCategoryValueSleepAnalysisAsleepUnspecified":
    case "HKCategoryValueSleepAnalysisAsleep": return "asleep_unspecified";
    case "HKCategoryValueSleepAnalysisAsleepCore": return "core";
    case "HKCategoryValueSleepAnalysisAsleepDeep": return "deep";
    case "HKCategoryValueSleepAnalysisAsleepREM": return "rem";
    case "HKCategoryValueSleepAnalysisAwake": return "awake";
    default: return null;
  }
}

/**
 * "YYYY-MM-DD hh:mm:ss +hhmm" → epoch seconds and the offset in seconds; null when not that form or
 * not a real time (month 13, 31 February, hour 24, offset beyond ±14:00). Date.UTC would roll such
 * fields over into a different, real time, so they are checked before it runs.
 */
export function appleTime(s: string): { t: number; offset: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se, oh, om] = [+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], +m[8], +m[9]];
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate(); // days in month `mo`
  if (mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || se > 59 || om > 59 || oh * 60 + om > 14 * 60) return null;
  const off = (oh * 3600 + om * 60) * (m[7] === "-" ? -1 : 1);
  return { t: Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - off, offset: off };
}

/** Health writes heart rate in count/min; a record in any other unit (or none) is skipped, never converted. */
export const HR_UNIT = "count/min";

/** A heart-rate value as Health writes it: plain decimal digits, e.g. "62" or "58.5". Anything else is NaN. */
export function bpm(s: string | null): number {
  return s !== null && /^\d{1,3}(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

export interface AppleWindow {
  id: string;
  kind: "night" | "workout";
  start: number;
  end: number;
  offset_start: number;
  offset_end: number;
  /** Seconds per sleep state (nights only). */
  sleep?: Partial<Record<SleepState, number>>;
  /** Workout activity in a short form, e.g. "running" (workouts only). */
  activity?: string;
}

export interface AppleIndex { windows: AppleWindow[]; heart_rate_records: number; sleep_records: number }

export interface ParseOpts {
  onProgress?: (bytes: number, total: number) => void;
  signal?: { aborted: boolean };
  /** Sleep records closer than this join one night (default 2 h). */
  nightGapS?: number;
}

// ---------------------------------------------------------------- streaming tag scan

type TagFn = (kind: "open" | "empty" | "close", name: string, attrText: string) => void;

/** Tags only; text, comments, PIs and CDATA are skipped; an inline DOCTYPE subset is skipped whole, even a malformed one. */
export function tagScanner(onTag: TagFn) {
  let buf = "";
  let inDoctype = false;
  return {
    push(chunk: string) {
      buf += chunk;
      let i = 0;
      for (;;) {
        if (inDoctype) {
          const end = buf.indexOf("]>", i);
          if (end < 0) { buf = buf.slice(Math.max(i, buf.length - 1)); return; }
          inDoctype = false; i = end + 2; continue;
        }
        const lt = buf.indexOf("<", i);
        if (lt < 0) { buf = ""; return; }
        if (lt + 1 >= buf.length) { buf = buf.slice(lt); return; }
        const next = buf.charCodeAt(lt + 1);
        if (next === 33 /* ! */) {
          if (buf.length < lt + 9) { buf = buf.slice(lt); return; }
          if (buf.startsWith("<!--", lt)) { const e = buf.indexOf("-->", lt + 4); if (e < 0) { buf = buf.slice(lt); return; } i = e + 3; continue; }
          if (buf.startsWith("<![CDATA[", lt)) { const e = buf.indexOf("]]>", lt + 9); if (e < 0) { buf = buf.slice(lt); return; } i = e + 3; continue; }
          if (buf.startsWith("<!DOCTYPE", lt)) {
            const gt = buf.indexOf(">", lt), br = buf.indexOf("[", lt);
            if (gt < 0 && br < 0) { buf = buf.slice(lt); return; }
            if (br >= 0 && (gt < 0 || br < gt)) { inDoctype = true; i = br + 1; continue; }
            i = gt + 1; continue;
          }
          const gt = buf.indexOf(">", lt);
          if (gt < 0) { buf = buf.slice(lt); return; }
          i = gt + 1; continue;
        }
        if (next === 63 /* ? */) { const e = buf.indexOf("?>", lt); if (e < 0) { buf = buf.slice(lt); return; } i = e + 2; continue; }
        let j = lt + 1, q = 0;
        for (; j < buf.length; j++) {
          const ch = buf.charCodeAt(j);
          if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break;
        }
        if (j >= buf.length) { buf = buf.slice(lt); return; }
        const inner = buf.slice(lt + 1, j);
        if (inner.charCodeAt(0) === 47) onTag("close", inner.slice(1).trim(), "");
        else {
          const self = inner.charCodeAt(inner.length - 1) === 47;
          const body = self ? inner.slice(0, -1) : inner;
          const sp = body.search(/\s/);
          onTag(self ? "empty" : "open", sp < 0 ? body : body.slice(0, sp), sp < 0 ? "" : body.slice(sp));
        }
        i = j + 1;
      }
    },
  };
}

/**
 * One attribute's value from a tag's attribute text, without building a map of all of them.
 * Walks the attributes left to right as XML writes them: any whitespace before a name, optional
 * whitespace around "=", single or double quotes. A name inside another attribute's value is
 * never matched. Malformed text ends the walk with null.
 */
export function attr(text: string, name: string): string | null {
  const n = text.length;
  let i = 0;
  const ws = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;
  while (i < n) {
    while (i < n && ws(text.charCodeAt(i))) i++;
    const k0 = i;
    while (i < n && !ws(text.charCodeAt(i)) && text[i] !== "=") i++;
    if (i === k0) return null;
    const key = text.slice(k0, i);
    while (i < n && ws(text.charCodeAt(i))) i++;
    if (text[i] !== "=") return null;
    i++;
    while (i < n && ws(text.charCodeAt(i))) i++;
    const q = text[i];
    if (q !== '"' && q !== "'") return null;
    const e = text.indexOf(q, i + 1);
    if (e < 0) return null;
    if (key === name) return text.slice(i + 1, e);
    i = e + 1;
  }
  return null;
}

/** Feeds the main entry's text to `onTag`; checks the root closes; maps every failure to a code. */
async function scanExport(blob: Blob, onTag: TagFn, opts: ParseOpts): Promise<void> {
  const { entries } = await readDirectory(blob);
  const e = mainEntry(entries);
  const stream = await entryStream(blob, e);
  let rootOpen = 0, rootClosed = false, sawRoot = false;
  const scanner = tagScanner((kind, name, a) => {
    if (name === "HealthData") {
      if (kind === "open") { sawRoot = true; rootOpen++; }
      else if (kind === "close") rootClosed = true;
      else if (kind === "empty") { sawRoot = true; rootClosed = true; }
    }
    onTag(kind, name, a);
  });
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let n = 0, last = 0;
  try {
    for (;;) {
      if (opts.signal?.aborted) { await reader.cancel().catch(() => {}); throw new AppleError("cancelled"); }
      const { value, done } = await reader.read();
      if (done) break;
      n += value.byteLength;
      scanner.push(dec.decode(value, { stream: true }));
      const now = Date.now();
      if (opts.onProgress && now - last > 100) { last = now; opts.onProgress(n, e.usize); }
    }
    scanner.push(dec.decode());
  } catch (err) {
    if (err instanceof AppleError) throw err;
    throw new AppleError("unreadable", "inflate"); // a cut-off or damaged deflate stream
  }
  if (!sawRoot || !rootClosed || rootOpen !== 1) throw new AppleError("unreadable", "not_health_export");
}

const HR = APPLE_ASSUMPTIONS.heartRate;
const SLEEP = APPLE_ASSUMPTIONS.sleep;

/** Pass 1: nights and workouts. `nosignal` when the export has neither heart rate nor sleep. */
export async function indexExport(blob: Blob, opts: ParseOpts = {}): Promise<AppleIndex> {
  const gap = opts.nightGapS ?? 7200;
  let hr = 0, sl = 0;
  type Night = { start: number; end: number; os: number; oe: number; sleep: Partial<Record<SleepState, number>> };
  const sleeps: { s: number; e: number; os: number; oe: number; st: SleepState }[] = [];
  const workouts: AppleWindow[] = [];
  await scanExport(blob, (kind, name, a) => {
    if (kind === "close") return;
    if (name === "Record") {
      const type = attr(a, "type");
      if (type === HR) { if (attr(a, "unit") === HR_UNIT) hr++; return; }
      if (type !== SLEEP) return;
      const st = sleepState(attr(a, "value") ?? "");
      const s = appleTime(attr(a, "startDate") ?? ""), e = appleTime(attr(a, "endDate") ?? "");
      if (!st || !s || !e || e.t < s.t) return;
      sl++;
      sleeps.push({ s: s.t, e: e.t, os: s.offset, oe: e.offset, st });
    } else if (name === "Workout") {
      const s = appleTime(attr(a, "startDate") ?? ""), e = appleTime(attr(a, "endDate") ?? "");
      if (!s || !e || e.t <= s.t) return;
      const act = (attr(a, "workoutActivityType") ?? "").replace(/^HKWorkoutActivityType/, "").toLowerCase() || "workout";
      workouts.push({ id: "", kind: "workout", start: s.t, end: e.t, offset_start: s.offset, offset_end: e.offset, activity: act });
    }
  }, opts);
  if (hr === 0 && sl === 0) throw new AppleError("nosignal");
  // Nights: sleep records sorted by start, joined while the next starts within `gap` of the current end.
  sleeps.sort((x, y) => x.s - y.s);
  const nights: Night[] = [];
  for (const r of sleeps) {
    const cur = nights.at(-1);
    if (cur && r.s <= cur.end + gap) {
      if (r.e > cur.end) { cur.end = r.e; cur.oe = r.oe; }
      cur.sleep[r.st] = (cur.sleep[r.st] ?? 0) + (r.e - r.s);
    } else nights.push({ start: r.s, end: r.e, os: r.os, oe: r.oe, sleep: { [r.st]: r.e - r.s } });
  }
  const windows: AppleWindow[] = [
    ...nights.map((n, i) => ({ id: `n${i + 1}`, kind: "night" as const, start: n.start, end: n.end, offset_start: n.os, offset_end: n.oe, sleep: n.sleep })),
    ...workouts.sort((x, y) => x.start - y.start).map((w, i) => ({ ...w, id: `w${i + 1}` })),
  ];
  return { windows, heart_rate_records: hr, sleep_records: sl };
}

export interface HeartRateWindow { t: Float64Array; v: Float64Array; offset: Float64Array; n: number }

class Grow {
  a = new Float64Array(1024);
  n = 0;
  push(x: number) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = x; }
  done() { return this.a.slice(0, this.n); }
}

/** Pass 2: the heart-rate readings whose start lies in [start, end], in file order sorted by time. */
export async function extractHeartRate(blob: Blob, w: Pick<AppleWindow, "start" | "end">, opts: ParseOpts = {}): Promise<HeartRateWindow> {
  const t = new Grow(), v = new Grow(), off = new Grow();
  await scanExport(blob, (kind, name, a) => {
    if (kind === "close" || name !== "Record" || attr(a, "type") !== HR) return;
    if (attr(a, "unit") !== HR_UNIT) return; // another or no unit is not read as beats per minute
    const s = appleTime(attr(a, "startDate") ?? "");
    if (!s || s.t < w.start || s.t > w.end) return;
    const x = bpm(attr(a, "value")); // a missing or empty value is no reading, not 0 bpm
    if (!Number.isFinite(x)) return;
    t.push(s.t); v.push(x); off.push(s.offset);
  }, opts);
  const n = t.n;
  const tt = t.done(), vv = v.done(), oo = off.done();
  // Exports are usually in time order per source; sort to be sure, keeping the three columns together.
  const idx = Array.from({ length: n }, (_, i) => i).sort((i, j) => tt[i] - tt[j]);
  const T = new Float64Array(n), V = new Float64Array(n), O = new Float64Array(n);
  idx.forEach((k, i) => { T[i] = tt[k]; V[i] = vv[k]; O[i] = oo[k]; });
  return { t: T, v: V, offset: O, n };
}
