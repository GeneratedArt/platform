/**
 * REL-603 (#96): `fromColumns` in slices, so building a large import's series never holds the
 * main thread for one long task.
 *
 * Measured on `main` @ 341d4de: 60 MB synthetic CSV, 2,029,501 readings, Chromium at 4× CPU,
 * 390×844. Parsing runs in the import worker and makes no main-thread long task. The one
 * `fromColumns` call that follows took 206–245 ms in a single task, against a 200 ms budget.
 *
 * `fromColumnsSliced` returns the same `Series` as `fromColumns` (window-segment.ts), field
 * for field. It walks the rows in slices of `sliceRows` and yields to the event loop between
 * them. It also takes an `AbortSignal`, so a Cancel that arrives while the series is being
 * built stops it, and a retry starts from nothing.
 *
 * Bound: every pass over the rows is sliced. The only unsliced step is the index sort for
 * out-of-order input. A time-ordered export, the common case, skips that sort.
 */
import { resolveWallTime } from "../import/time";
import type { ColumnsInput } from "./window-segment";
import type { Series, SourceClass } from "./window-types";

/** Rows per slice: about 40 ms at 4× CPU on the measured profile, well under the 200 ms budget. */
export const SLICE_ROWS = 100_000;

export class SeriesBuildCancelled extends Error {
  readonly code = "cancelled";
  constructor() { super("cancelled"); }
}

const yieldTask = () => new Promise<void>((res) => setTimeout(res, 0));

export async function fromColumnsSliced(
  c: ColumnsInput,
  meta: { kind: string; unit: string; source_class: SourceClass; deviceZone: string },
  opts: { sliceRows?: number; signal?: AbortSignal; yieldFn?: () => Promise<void> } = {},
): Promise<Series> {
  const step = Math.max(1, Math.floor(opts.sliceRows ?? SLICE_ROWS));
  const pause = opts.yieldFn ?? yieldTask;
  const check = () => { if (opts.signal?.aborted) throw new SeriesBuildCancelled(); };
  const n = c.n;
  check();

  // Is the input already in time order? (Sliced.)
  let sorted = true;
  for (let s = 1; s < n && sorted; s += step) {
    const e = Math.min(n, s + step);
    for (let i = s; i < e; i++) if (c.t[i] < c.t[i - 1]) { sorted = false; break; }
    if (sorted && e < n) { await pause(); check(); }
  }
  let idx: Uint32Array | null = null;
  if (!sorted) {
    idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    idx.sort((a, b) => c.t[a] - c.t[b] || a - b); // the one unsliced step, out-of-order input only
    await pause(); check();
  }

  // Was an offset written anywhere? (Sliced; stops at the first one.)
  let anyOffset = false;
  for (let s = 0; s < n && !anyOffset; s += step) {
    const e = Math.min(n, s + step);
    for (let i = s; i < e; i++) if (!Number.isNaN(c.offset[i])) { anyOffset = true; break; }
    if (!anyOffset && e < n) { await pause(); check(); }
  }
  const naive = c.timed && !anyOffset;

  const t = new Float64Array(n), v = new Float64Array(n), off = new Int32Array(n);
  let m = 0, dup = 0, lastOff = 0;
  const offCache = new Map<number, number>(); // hour bucket -> offset, kept across slices
  for (let s = 0; s < n; s += step) {
    const e = Math.min(n, s + step);
    for (let k = s; k < e; k++) {
      const i = idx ? idx[k] : k;
      let ti = c.t[i];
      let oi: number;
      if (!c.timed) oi = 0;
      else if (naive) {
        const hb = Math.floor(ti / 3600);
        let o = offCache.get(hb);
        if (o === undefined) { o = resolveWallTime(ti, meta.deviceZone).offset_s; offCache.set(hb, o); }
        oi = o;
        ti = ti - o;
      } else oi = Number.isNaN(c.offset[i]) ? lastOff : c.offset[i];
      lastOff = oi;
      if (m > 0 && ti === t[m - 1]) { dup++; continue; }
      t[m] = ti; v[m] = c.v[i]; off[m] = oi; m++;
    }
    if (e < n) { await pause(); check(); }
  }
  check();
  return {
    kind: meta.kind, unit: meta.unit, source_class: meta.source_class,
    t: m === n ? t : t.slice(0, m), v: m === n ? v : v.slice(0, m), offset_s: m === n ? off : off.slice(0, m),
    zone: naive ? meta.deviceZone : null,
    zone_source: !c.timed ? "none" : naive ? "device" : "file",
    timed: c.timed, duplicate_count: dup,
  };
}
