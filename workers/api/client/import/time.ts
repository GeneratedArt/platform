/**
 * Timestamp parsing to unix seconds with the offset as written (REL-208, #51). Pure.
 *
 * - ISO 8601 with an offset or Z: exact instant, offset kept.
 * - ISO 8601 without an offset ("2026-03-01T23:10:00" or with a space): wall-clock
 *   time as written; `offset_s` is null and `t` is that wall time read as UTC. The
 *   caller resolves it in the device's zone and says so on the page.
 * - "YYYY-MM-DD hh:mm:ss +hhmm" (Health export style).
 * - Epoch seconds (9-10 digits) and epoch milliseconds (12-13 digits, converted).
 */

export interface ParsedTime {
  /** Unix seconds (may be fractional). For wall-clock times: the wall time read as UTC. */
  t: number;
  /** Offset from UTC in seconds as written, or null when the text had none. */
  offset_s: number | null;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

export function parseTimestamp(raw: string): ParsedTime | null {
  const s = raw.trim();
  if (s === "") return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    const digits = s.split(".")[0].length;
    if (digits >= 12 && digits <= 13) return { t: n / 1000, offset_s: 0 };
    if (digits >= 9 && digits <= 10) return { t: n, offset_s: 0 };
    return null;
  }
  const m = ISO.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se = "0", frac = "0", z] = m;
  const month = +mo, day = +d, hour = +h, minute = +mi, second = +se;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  const wall = Date.UTC(+y, month - 1, day, hour, minute, second) / 1000 + Number("0." + frac);
  if (!Number.isFinite(wall)) return null;
  if (!z) return { t: wall, offset_s: null };
  if (z.toUpperCase() === "Z") return { t: wall, offset_s: 0 };
  const sign = z[0] === "-" ? -1 : 1;
  const digits = z.slice(1).replace(":", "");
  const off = sign * (Number(digits.slice(0, 2)) * 3600 + Number(digits.slice(2, 4)) * 60);
  if (Math.abs(off) > 50_400) return null;
  return { t: wall - off, offset_s: off };
}

/** Whether a header names a time column. */
export const TIME_HEADER = /time|date|timestamp|epoch|^t$/i;

/**
 * Resolve a wall-clock time (offset unknown) in a zone. Uses Intl to find the
 * zone's offset at that instant (two passes, correct except inside a DST gap).
 */
export function resolveWallTime(wallAsUtc: number, zone: string): { t: number; offset_s: number } {
  const off1 = zoneOffsetAt(wallAsUtc, zone);
  const t1 = wallAsUtc - off1;
  const off2 = zoneOffsetAt(t1, zone);
  return { t: wallAsUtc - off2, offset_s: off2 };
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
/** Offset of `zone` from UTC, in seconds, at unix time `t`. */
export function zoneOffsetAt(t: number, zone: string): number {
  let f = dtfCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    dtfCache.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(Math.floor(t) * 1000))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  return Math.round((asUtc - Math.floor(t)) / 60) * 60;
}
