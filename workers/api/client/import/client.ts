/**
 * Main-thread wrapper for the import worker (REL-208, #51).
 *
 * - `scan(file)` resolves with the column list; `read(file, value, time)` with the two columns.
 * - `cancel()` terminates the worker and starts a fresh one, so a cancel is immediate and
 *   nothing read so far survives.
 * - Worker crashes map to `worker_failed`; codes only, never file details.
 */
import type { ColumnInfo } from "./engine";
import { ImportError, type FileKind, type ImportErrorCode } from "./limits";

export interface ScanMessage {
  kind: FileKind;
  rows: number;
  columns: ColumnInfo[];
  suggestedValue: number | null;
  suggestedTime: number | null;
}
export interface ReadMessage {
  t: Float64Array;
  v: Float64Array;
  offset: Float64Array;
  n: number;
  timed: boolean;
  skipped: number;
}
export interface Progress {
  bytes: number;
  total: number;
  rows: number;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void; onProgress?: (p: Progress) => void };

export class ImportClient {
  private w: Worker | null = null;
  private pending: Pending | null = null;

  constructor(private workerUrl: string, private makeWorker: (url: string) => Worker = (u) => new Worker(u)) {}

  private worker(): Worker {
    if (this.w) return this.w;
    const w = this.makeWorker(this.workerUrl);
    w.onmessage = (ev: MessageEvent) => {
      const m = ev.data as { type: string; [k: string]: unknown };
      const p = this.pending;
      if (!p) return;
      if (m.type === "progress") p.onProgress?.({ bytes: m.bytes as number, total: m.total as number, rows: m.rows as number });
      else if (m.type === "columns") { this.pending = null; p.resolve(m); }
      else if (m.type === "signal") {
        this.pending = null;
        p.resolve({ t: new Float64Array(m.t as ArrayBuffer), v: new Float64Array(m.v as ArrayBuffer), offset: new Float64Array(m.offset as ArrayBuffer), n: m.n, timed: m.timed, skipped: m.skipped });
      } else if (m.type === "error") { this.pending = null; p.reject(new ImportError(m.code as ImportErrorCode, m.row as number | undefined)); }
    };
    w.onerror = (ev) => {
      ev.preventDefault?.();
      this.reset("worker_failed");
    };
    this.w = w;
    return w;
  }

  private run<T>(msg: unknown, onProgress?: (p: Progress) => void): Promise<T> {
    if (this.pending) this.reset("cancelled");
    return new Promise<T>((resolve, reject) => {
      this.pending = { resolve: resolve as (v: unknown) => void, reject, onProgress };
      this.worker().postMessage(msg);
    });
  }

  scan(file: File, phone: boolean, onProgress?: (p: Progress) => void): Promise<ScanMessage> {
    return this.run<ScanMessage>({ type: "scan", file, phone }, onProgress);
  }

  read(file: File, valueColumn: number, timeColumn: number | null, onProgress?: (p: Progress) => void): Promise<ReadMessage> {
    return this.run<ReadMessage>({ type: "read", file, valueColumn, timeColumn }, onProgress);
  }

  /** Stop at once: the worker is terminated and replaced; the pending promise rejects with `cancelled`. */
  cancel(): void {
    this.reset("cancelled");
  }

  private reset(code: ImportErrorCode) {
    const p = this.pending;
    this.pending = null;
    this.w?.terminate();
    this.w = null;
    p?.reject(new ImportError(code));
  }

  dispose(): void {
    this.reset("cancelled");
  }
}
