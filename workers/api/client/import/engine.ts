/**
 * Import engine (REL-208, #51): the two passes the worker runs. Pure apart from the
 * standard stream and text APIs, so Node tests run exactly this code.
 *
 * Pass 1 (`scanFile`) streams the file and keeps only per-column running statistics.
 * Pass 2 (`readFile`) streams it again and keeps only the chosen value and time columns
 * in growable typed arrays. Memory stays bounded by two columns, never the whole file
 * (JSON excepted: it is parsed whole, under a lower limit).
 *
 * Nothing here logs, posts or stores the file name, column names or cell values.
 */
import { CsvError, CsvParser, cellNumber, type Separator } from "./csv";
import { longestArray, jsonColumns, jsonRowCells } from "./json";
import { GROW_START, ImportError, LIMITS, type FileKind } from "./limits";
import { TIME_HEADER, parseTimestamp } from "./time";
import { TrackScanner, XmlError } from "./xml";

export interface ColumnInfo {
  index: number;
  /** Header text, or "Column n" when the file has no header row. Shown only on the page. */
  name: string;
  numericCount: number;
  /** Whether the numbers in the column change. */
  varies: boolean;
  /** Count of cells that parse as a timestamp. */
  timeCount: number;
  isTime: boolean;
  /** A short description of what the column looks like, never its values. */
  looksLike: string;
}

export interface ScanResult {
  kind: FileKind;
  rows: number;
  columns: ColumnInfo[];
  suggestedValue: number | null;
  suggestedTime: number | null;
  separator?: Separator;
  hasHeader: boolean;
}

export interface ReadResult {
  /** Unix seconds per sample, or row index when the file has no time column. */
  t: Float64Array;
  v: Float64Array;
  /** Offset in seconds per sample as written; NaN where the text gave none. */
  offset: Float64Array;
  n: number;
  timed: boolean;
  /** Rows whose value or time could not be read (skipped, counted). */
  skipped: number;
}

export interface EngineOpts {
  onProgress?: (bytes: number, rows: number) => void;
  signal?: { aborted: boolean };
  maxRows?: number;
  /** Minimum interval between progress callbacks in ms (default 100: at most ten per second). */
  progressEveryMs?: number;
  /** Yield to the event loop this often (ms) so a cancel message can arrive. */
  yieldEveryMs?: number;
}

const PREFERRED = /heart|hr\b|bpm|pulse|rate|pace|speed|cadence|steps|depth|spo2|oxygen|value/i;

/** Decode a byte stream to text chunks, counting bytes for progress. */
async function* textChunks(stream: ReadableStream<Uint8Array>, opts: EngineOpts, rowsRef: { rows: number }): AsyncGenerator<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder("utf-8");
  let bytes = 0;
  let lastP = 0;
  let lastY = Date.now();
  const every = opts.progressEveryMs ?? 100;
  const yieldEvery = opts.yieldEveryMs ?? 50;
  try {
    for (;;) {
      if (opts.signal?.aborted) throw new ImportError("cancelled");
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      yield dec.decode(value, { stream: true });
      const now = Date.now();
      if (opts.onProgress && now - lastP >= every) { lastP = now; opts.onProgress(bytes, rowsRef.rows); }
      if (now - lastY >= yieldEvery) { lastY = now; await new Promise((r) => setTimeout(r, 0)); }
    }
    const tail = dec.decode();
    if (tail) yield tail;
    opts.onProgress?.(bytes, rowsRef.rows);
  } finally {
    reader.releaseLock?.();
  }
}

class Stats {
  numeric = 0;
  first = NaN;
  varies = false;
  time = 0;
  nonEmpty = 0;
  integers = true;
  add(raw: string, sep: Separator | null) {
    if (raw === "") return;
    this.nonEmpty++;
    const n = cellNumber(raw, sep);
    if (Number.isFinite(n)) {
      this.numeric++;
      if (!Number.isInteger(n)) this.integers = false;
      if (Number.isNaN(this.first)) this.first = n;
      else if (n !== this.first) this.varies = true;
    }
    if (this.time < 64 || this.time === this.nonEmpty - 1) {
      // Count timestamps cheaply: test every cell until one fails, then sample.
      if (parseTimestamp(raw)) this.time++;
    }
  }
}

function describe(s: Stats, isTime: boolean, rows: number): string {
  if (isTime) return "Dates and times";
  if (s.numeric === 0) return s.nonEmpty ? "Text, so it cannot be drawn" : "Empty";
  if (!s.varies) return "The same number in every row";
  const share = rows ? s.numeric / rows : 0;
  const kind = s.integers ? "Whole numbers" : "Numbers";
  return share >= 0.95 ? `${kind}, no gaps` : share >= 0.5 ? `${kind} with some empty rows` : `${kind}, mostly empty`;
}

function finishScan(kind: FileKind, names: string[], stats: Stats[], rows: number, hasHeader: boolean, sep?: Separator): ScanResult {
  const columns: ColumnInfo[] = names.map((name, index) => {
    const s = stats[index] ?? new Stats();
    const isTime = (TIME_HEADER.test(name) && s.time > 0) || (s.time > 0 && s.time >= 0.9 * s.nonEmpty && s.numeric < s.nonEmpty);
    return { index, name, numericCount: s.numeric, varies: s.varies, timeCount: s.time, isTime, looksLike: describe(s, isTime, rows) };
  });
  const candidates = columns.filter((c) => !c.isTime && c.numericCount >= 8);
  if (!candidates.length) throw new ImportError("no_numeric_column");
  const score = (c: ColumnInfo) => (PREFERRED.test(c.name) ? 1e9 : 0) + (c.varies ? 1e8 : 0) + c.numericCount;
  const suggestedValue = [...candidates].sort((a, b) => score(b) - score(a))[0].index;
  const timeCol = columns.find((c) => c.isTime);
  return { kind, rows, columns, suggestedValue, suggestedTime: timeCol ? timeCol.index : null, separator: sep, hasHeader };
}

const isHeaderRow = (cells: string[], sep: Separator | null) =>
  cells.some((c) => c !== "" && !Number.isFinite(cellNumber(c, sep)) && !parseTimestamp(c));

const XML_COLUMNS = ["time", "heart rate", "cadence"];

/** Pass 1: column statistics only. */
export async function scanFile(stream: ReadableStream<Uint8Array>, kind: FileKind, opts: EngineOpts = {}): Promise<ScanResult> {
  const maxRows = opts.maxRows ?? LIMITS.maxRows;
  const ref = { rows: 0 };
  if (kind === "csv") {
    let names: string[] | null = null;
    let hasHeader = false;
    const stats: Stats[] = [];
    let sep: Separator | null = null;
    const p = new CsvParser((cells) => {
      sep = p.separator;
      if (names === null) {
        if (isHeaderRow(cells, sep)) { names = cells.map((c, i) => c || `Column ${i + 1}`); hasHeader = true; return; }
        names = cells.map((_, i) => `Column ${i + 1}`);
      }
      if (++ref.rows > maxRows) throw new ImportError("too_many_rows", ref.rows);
      for (let i = 0; i < cells.length; i++) {
        if (i >= names.length) names.push(`Column ${i + 1}`);
        (stats[i] ??= new Stats()).add(cells[i], sep);
      }
    });
    try {
      for await (const chunk of textChunks(stream, opts, ref)) p.push(chunk);
      p.end();
    } catch (e) {
      if (e instanceof CsvError) throw new ImportError(e.code, e.row);
      throw e;
    }
    if (!names || ref.rows === 0) throw new ImportError("not_csv");
    return finishScan(kind, names, stats, ref.rows, hasHeader, p.separator ?? undefined);
  }
  if (kind === "gpx" || kind === "tcx") {
    const stats = [new Stats(), new Stats(), new Stats()];
    const sc = new TrackScanner((pt) => {
      if (++ref.rows > maxRows) throw new ImportError("too_many_rows", ref.rows);
      stats[0].add(pt.time ?? "", null);
      stats[1].add(Number.isFinite(pt.hr) ? String(pt.hr) : "", null);
      stats[2].add(Number.isFinite(pt.cad) ? String(pt.cad) : "", null);
    });
    try {
      for await (const chunk of textChunks(stream, opts, ref)) sc.push(chunk);
      sc.end();
    } catch (e) {
      if (e instanceof XmlError) throw new ImportError(e.code);
      throw e;
    }
    if (sc.points === 0) throw new ImportError("no_track_points");
    return finishScan(kind, XML_COLUMNS, stats, ref.rows, true);
  }
  // JSON: whole-file parse (lower size limit applies).
  const arr = await jsonArray(stream, opts, ref);
  const names = jsonColumns(arr);
  const stats = names.map(() => new Stats());
  for (const row of arr) {
    if (++ref.rows > maxRows) throw new ImportError("too_many_rows", ref.rows);
    const cells = jsonRowCells(row, names);
    for (let i = 0; i < cells.length; i++) stats[i].add(cells[i], null);
  }
  return finishScan(kind, names, stats, ref.rows, true);
}

async function jsonArray(stream: ReadableStream<Uint8Array>, opts: EngineOpts, ref: { rows: number }): Promise<unknown[]> {
  let text = "";
  for await (const chunk of textChunks(stream, opts, ref)) text += chunk;
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new ImportError("not_json"); }
  text = "";
  const arr = longestArray(data);
  if (!arr) throw new ImportError("no_numeric_column");
  return arr;
}

class Grow {
  a: Float64Array;
  n = 0;
  constructor(cap = GROW_START) { this.a = new Float64Array(cap); }
  push(x: number) {
    if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = x;
  }
  done(): Float64Array { return this.a.slice(0, this.n); }
}

/** Pass 2: the chosen value column and time column only. */
export async function readFile(
  stream: ReadableStream<Uint8Array>,
  kind: FileKind,
  valueCol: number,
  timeCol: number | null,
  opts: EngineOpts & { separator?: Separator; hasHeader?: boolean } = {},
): Promise<ReadResult> {
  const maxRows = opts.maxRows ?? LIMITS.maxRows;
  const ref = { rows: 0 };
  const t = new Grow(), v = new Grow(), off = new Grow();
  let skipped = 0;
  let first = NaN, varies = false;
  const take = (valueRaw: string, timeRaw: string | null, sep: Separator | null) => {
    if (++ref.rows > maxRows) throw new ImportError("too_many_rows", ref.rows);
    const x = cellNumber(valueRaw, sep);
    if (!Number.isFinite(x)) { skipped++; return; }
    if (timeCol !== null) {
      const pt = timeRaw ? parseTimestamp(timeRaw) : null;
      if (!pt) { skipped++; return; }
      t.push(pt.t);
      off.push(pt.offset_s === null ? NaN : pt.offset_s);
    } else {
      t.push(v.n);
      off.push(NaN);
    }
    if (Number.isNaN(first)) first = x;
    else if (x !== first) varies = true;
    v.push(x);
  };
  if (kind === "csv") {
    let header = opts.hasHeader ?? false;
    const p = new CsvParser((cells) => {
      if (header) { header = false; return; }
      take(cells[valueCol] ?? "", timeCol === null ? null : cells[timeCol] ?? "", p.separator);
    }, opts.separator);
    try {
      for await (const chunk of textChunks(stream, opts, ref)) p.push(chunk);
      p.end();
    } catch (e) {
      if (e instanceof CsvError) throw new ImportError(e.code, e.row);
      throw e;
    }
  } else if (kind === "gpx" || kind === "tcx") {
    const sc = new TrackScanner((pt) => {
      const cells = [pt.time ?? "", Number.isFinite(pt.hr) ? String(pt.hr) : "", Number.isFinite(pt.cad) ? String(pt.cad) : ""];
      take(cells[valueCol] ?? "", timeCol === null ? null : cells[timeCol], null);
    });
    try {
      for await (const chunk of textChunks(stream, opts, ref)) sc.push(chunk);
      sc.end();
    } catch (e) {
      if (e instanceof XmlError) throw new ImportError(e.code);
      throw e;
    }
  } else {
    const arr = await jsonArray(stream, opts, ref);
    const names = jsonColumns(arr);
    ref.rows = 0;
    for (const row of arr) {
      const cells = jsonRowCells(row, names);
      take(cells[valueCol] ?? "", timeCol === null ? null : cells[timeCol] ?? "", null);
    }
  }
  if (v.n < 8) throw new ImportError("no_numeric_column");
  if (!varies) throw new ImportError("constant_column");
  return { t: t.done(), v: v.done(), offset: off.done(), n: v.n, timed: timeCol !== null, skipped };
}
