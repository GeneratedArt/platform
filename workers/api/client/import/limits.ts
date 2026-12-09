/**
 * Import limits and the phone test, in one place (REL-208, #51).
 *
 * These values are proposals from the issue, not measurements. WEB and OWNER confirm them
 * after the manual device runs for gate G4. The design boards show 200 MB / 50 MB as
 * placeholders "until REL-208 sets them"; this module is where they are set.
 */

const MB = 1024 * 1024;

export const LIMITS = {
  computer: { stream: 60 * MB, json: 25 * MB, maxRows: 5_000_000 },
  // Phones (iOS Safari kills a tab well before a desktop would): fewer rows as well as fewer
  // bytes, so the read's typed arrays stay under PHONE_READ_BUDGET whatever the file holds.
  phone: { stream: 20 * MB, json: 8 * MB, maxRows: 1_000_000 },
  /** The computer cap; kept for callers that do not know the device. */
  maxRows: 5_000_000,
} as const;

export const maxRowsFor = (phone: boolean) => (phone ? LIMITS.phone.maxRows : LIMITS.computer.maxRows);

/** First capacity of the engine's growable arrays; each growth doubles it. */
export const GROW_START = 4096;

/**
 * Worst-case bytes the read pass holds at once for `rows` rows: three Float64 columns (time,
 * value, offset) at their final capacity, while the last one to grow still holds its old
 * half, or while done() copies all three to exact length. Transfer to the page moves the
 * buffers without a copy.
 */
export function peakReadBytes(rows: number): number {
  let cap = GROW_START;
  while (cap < rows) cap *= 2;
  return 8 * Math.max(3.5 * cap, 3 * cap + 3 * rows);
}

/** The phone's stated budget for the read pass (a proposal, confirmed by the G4 device runs). */
export const PHONE_READ_BUDGET = 64 * MB;

export type FileKind = "csv" | "json" | "gpx" | "tcx";
export const ACCEPTED_EXTENSIONS = [".csv", ".json", ".gpx", ".tcx"] as const;

export interface DeviceHints {
  coarsePointer: boolean;
  viewportWidth: number;
  /** navigator.deviceMemory where it exists (absent in Safari and Firefox). */
  deviceMemory?: number;
}

/** Phone: coarse pointer and viewport ≤ 820 px, or deviceMemory ≤ 4 where reported. */
export function isPhone(h: DeviceHints): boolean {
  if (h.coarsePointer && h.viewportWidth <= 820) return true;
  if (typeof h.deviceMemory === "number" && h.deviceMemory <= 4) return true;
  return false;
}

export function limitFor(kind: FileKind, phone: boolean): number {
  const l = phone ? LIMITS.phone : LIMITS.computer;
  return kind === "json" ? l.json : l.stream;
}

export const mbText = (bytes: number) => `${Math.round(bytes / MB)} MB`;

/** "60 MB on this computer" style sentence parts for the page. */
export function limitSentence(phone: boolean): string {
  const l = phone ? LIMITS.phone : LIMITS.computer;
  return `${mbText(l.stream)} for CSV, GPX and TCX files and ${mbText(l.json)} for JSON on this ${phone ? "phone" : "computer"}. A larger file is refused before any reading starts.`;
}

export type ImportErrorCode =
  | "too_large"
  | "too_many_rows"
  | "unsupported_type"
  | "health_export_unsupported"
  | "not_csv"
  | "csv_unterminated_quote"
  | "not_xml"
  | "not_json"
  | "no_numeric_column"
  | "constant_column"
  | "no_track_points"
  | "cancelled"
  | "worker_failed";

export class ImportError extends Error {
  constructor(public code: ImportErrorCode, public row?: number) {
    super(code);
  }
}

/** Classify a file by name before reading anything. */
export function kindOf(name: string): FileKind | "zip" | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (ext === "csv" || ext === "txt") return "csv";
  if (ext === "json") return "json";
  if (ext === "gpx") return "gpx";
  if (ext === "tcx") return "tcx";
  if (ext === "zip") return "zip";
  return null;
}

/** Checks that need no reading: type and size. Throws ImportError. */
export function precheck(name: string, size: number, phone: boolean): FileKind {
  const k = kindOf(name);
  if (k === "zip") throw new ImportError("health_export_unsupported");
  if (k === null) throw new ImportError("unsupported_type");
  if (size > limitFor(k, phone)) throw new ImportError("too_large");
  return k;
}
