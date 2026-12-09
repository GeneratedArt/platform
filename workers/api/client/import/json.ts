/**
 * JSON import: the longest-array rule from make.ts, run inside the worker (REL-208, #51).
 * JSON is parsed whole, which is why its size limit is lower than the streaming formats.
 */

/** Find the longest array of at least 8 items within depth 5 (same rule as make.ts:160-186). */
export function longestArray(data: unknown): unknown[] | null {
  let best: unknown[] | null = null;
  const walk = (v: unknown, depth: number) => {
    if (depth > 5 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      if (v.length >= 8 && (!best || v.length > best.length)) best = v;
      v.slice(0, 3).forEach((x) => walk(x, depth + 1));
      return;
    }
    Object.values(v as Record<string, unknown>).forEach((x) => walk(x, depth + 1));
  };
  walk(data, 0);
  return best;
}

/** Column names for an array of readings: "value" for bare numbers, else object keys (first 1000 rows, at most 64). */
export function jsonColumns(arr: unknown[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const row of arr.slice(0, 1000)) {
    if (typeof row === "number" || typeof row === "string") {
      if (!seen.has("value")) { seen.add("value"); names.push("value"); }
    } else if (row && typeof row === "object" && !Array.isArray(row)) {
      for (const k of Object.keys(row as Record<string, unknown>)) {
        if (!seen.has(k) && names.length < 64) { seen.add(k); names.push(k); }
      }
    }
  }
  return names;
}

/** Cells of one row as strings, in column order (numbers stringified; nested values empty). */
export function jsonRowCells(row: unknown, columns: string[]): string[] {
  if (typeof row === "number" || typeof row === "string") return columns.map((c) => (c === "value" ? String(row) : ""));
  if (!row || typeof row !== "object") return columns.map(() => "");
  const o = row as Record<string, unknown>;
  return columns.map((c) => {
    const v = o[c];
    return typeof v === "number" || typeof v === "string" ? String(v) : "";
  });
}
