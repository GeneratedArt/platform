/**
 * Streaming CSV state machine (REL-208, #51). Pure: no DOM, no Worker APIs.
 *
 * Handles quoted fields, doubled quotes, separators and line breaks inside quotes,
 * `,` `;` and tab separators, decimal comma when the separator is `;`, a byte-order
 * mark and CRLF. Feeding the input in any chunking gives the same rows.
 *
 * The separator is detected from the first record (outside quotes) unless given.
 * Rows are delivered through `onRow`; nothing is retained, so memory stays bounded
 * by the longest single record.
 */

export type Separator = "," | ";" | "\t";

export class CsvError extends Error {
  constructor(public code: "csv_unterminated_quote" | "not_csv", public row?: number) {
    super(code);
  }
}

const QUOTE = 34, CR = 13, LF = 10;

export class CsvParser {
  private sep: number | null;
  private field = "";
  private row: string[] = [];
  private inQuotes = false;
  private quotePending = false; // saw a quote inside a quoted field: either "" or end of quotes
  private atStart = true;
  private pendingCR = false;
  private firstLine = ""; // buffered text until the separator is known
  private rows = 0;
  private fieldWasQuoted = false;

  constructor(private onRow: (cells: string[], rowIndex: number) => void, separator?: Separator) {
    this.sep = separator ? separator.charCodeAt(0) : null;
  }

  get separator(): Separator | null {
    return this.sep === null ? null : (String.fromCharCode(this.sep) as Separator);
  }

  get rowCount(): number {
    return this.rows;
  }

  push(chunk: string): void {
    if (this.atStart) {
      if (chunk.length === 0) return;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
      this.atStart = false;
    }
    if (this.sep === null) {
      this.firstLine += chunk;
      const sep = detectSeparator(this.firstLine);
      if (sep === null) return; // need more text
      this.sep = sep.charCodeAt(0);
      chunk = this.firstLine;
      this.firstLine = "";
    }
    this.consume(chunk);
  }

  end(): void {
    if (this.sep === null) {
      const text = this.firstLine;
      this.firstLine = "";
      this.sep = (detectSeparator(text, true) ?? ",").charCodeAt(0);
      this.consume(text);
    }
    if (this.inQuotes && !this.quotePending) throw new CsvError("csv_unterminated_quote", this.rows);
    if (this.field !== "" || this.row.length > 0 || this.fieldWasQuoted) this.endRow();
  }

  private endField(): void {
    this.row.push(this.fieldWasQuoted ? this.field : this.field.trim());
    this.field = "";
    this.fieldWasQuoted = false;
  }

  private endRow(): void {
    this.endField();
    const cells = this.row;
    this.row = [];
    // Skip blank lines.
    if (cells.length === 1 && cells[0] === "") return;
    this.onRow(cells, this.rows++);
  }

  private consume(s: string): void {
    const sep = this.sep as number;
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (this.pendingCR) {
        this.pendingCR = false;
        if (c === LF) { start = i + 1; continue; }
      }
      if (this.inQuotes) {
        if (this.quotePending) {
          this.quotePending = false;
          if (c === QUOTE) { this.field += '"'; start = i + 1; continue; }
          this.inQuotes = false; // the previous quote closed the field; fall through
        } else {
          if (c === QUOTE) { this.field += s.slice(start, i); this.quotePending = true; start = i + 1; }
          continue;
        }
      }
      if (c === QUOTE && this.field.trim() === "" && s.slice(start, i).trim() === "") {
        this.field = "";
        this.inQuotes = true;
        this.fieldWasQuoted = true;
        start = i + 1;
        continue;
      }
      if (c === sep) {
        this.field += s.slice(start, i);
        this.endField();
        start = i + 1;
      } else if (c === LF || c === CR) {
        this.field += s.slice(start, i);
        this.endRow();
        if (c === CR) this.pendingCR = true;
        start = i + 1;
      }
    }
    if (start < s.length) {
      if (this.inQuotes && !this.quotePending) this.field += s.slice(start);
      else if (!this.inQuotes) this.field += s.slice(start);
    }
  }
}

/**
 * Pick the separator from the first record: the most frequent of `;`, tab and `,`
 * outside quotes. Returns null when the first line break has not arrived yet
 * (unless `final`).
 */
export function detectSeparator(text: string, final = false): Separator | null {
  let inQ = false;
  const n = { ",": 0, ";": 0, "\t": 0 };
  let i = 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === "\n" || ch === "\r")) break;
    else if (!inQ && (ch === "," || ch === ";" || ch === "\t")) n[ch]++;
  }
  if (i >= text.length && !final) return null;
  if (n[";"] > n[","] && n[";"] >= n["\t"]) return ";";
  if (n["\t"] > n[","]) return "\t";
  return ",";
}

/** Number from a cell. With `;` as separator a decimal comma is accepted. */
export function cellNumber(raw: string, sep: Separator | null): number {
  const s = raw.trim();
  if (s === "") return NaN;
  const t = sep === ";" ? s.replace(",", ".") : s;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return NaN;
  return Number(t);
}

/** Parse a whole string (tests and small files). */
export function parseCsvText(text: string, separator?: Separator): { rows: string[][]; separator: Separator } {
  const rows: string[][] = [];
  const p = new CsvParser((r) => rows.push(r), separator);
  p.push(text);
  p.end();
  return { rows, separator: p.separator ?? "," };
}
