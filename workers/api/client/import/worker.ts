/**
 * Import Web Worker entry (REL-208, #51). Built as a classic script to
 * assets/js/ga-import-worker.js (`npm run build:import-worker`).
 *
 * Protocol (same-origin postMessage, not HTTP):
 *   main → worker  { type: "scan", file, phone }
 *                  { type: "read", file, valueColumn, timeColumn }
 *   worker → main  { type: "progress", bytes, total, rows }          (at most ten per second)
 *                  { type: "columns", columns, suggestedValue, suggestedTime, rows, kind }
 *                  { type: "signal", t, v, offset, n, timed, skipped } (ArrayBuffers transferred)
 *                  { type: "error", code, row? }
 * Errors carry a typed code and at most a row number: never the file name, a column name
 * or a cell value.
 */
import { readFile, scanFile, type ScanResult } from "./engine";
import { ImportError, maxRowsFor, precheck, type FileKind } from "./limits";

declare const self: DedicatedWorkerGlobalScope;

let last: { file: File; kind: FileKind; scan: ScanResult; phone: boolean } | null = null;

function post(msg: unknown, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

function fail(e: unknown) {
  if (e instanceof ImportError) post({ type: "error", code: e.code, ...(e.row !== undefined ? { row: e.row } : {}) });
  else post({ type: "error", code: "worker_failed" });
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data as { type: string; file: File; phone?: boolean; valueColumn?: number; timeColumn?: number | null };
  const total = m.file?.size ?? 0;
  const onProgress = (bytes: number, rows: number) => post({ type: "progress", bytes, total, rows });
  try {
    if (m.type === "scan") {
      const kind = precheck(m.file.name, m.file.size, !!m.phone);
      const phone = !!m.phone;
      const scan = await scanFile(m.file.stream(), kind, { onProgress, maxRows: maxRowsFor(phone) });
      last = { file: m.file, kind, scan, phone };
      post({ type: "columns", kind, rows: scan.rows, columns: scan.columns, suggestedValue: scan.suggestedValue, suggestedTime: scan.suggestedTime });
    } else if (m.type === "read") {
      // A structured-cloned File is a new object each time, so match on size and kind.
      if (!last || last.file.size !== m.file.size) throw new ImportError("worker_failed");
      const r = await readFile(last.file.stream(), last.kind, m.valueColumn ?? last.scan.suggestedValue ?? 0, m.timeColumn ?? null, {
        onProgress,
        maxRows: maxRowsFor(last.phone),
        separator: last.scan.separator,
        hasHeader: last.scan.hasHeader,
      });
      post({ type: "signal", t: r.t.buffer, v: r.v.buffer, offset: r.offset.buffer, n: r.n, timed: r.timed, skipped: r.skipped }, [r.t.buffer, r.v.buffer, r.offset.buffer]);
    }
  } catch (e) {
    fail(e);
  }
};
