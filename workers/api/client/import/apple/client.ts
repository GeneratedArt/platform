/**
 * Page side of the Apple export Worker (REL-209b, #75), for the import panel (REL-208, #51).
 *
 * One request at a time. Cancel terminates the Worker, which stops a read at once; the next
 * request starts a fresh one. While a request runs, sessionStorage[INFLIGHT_KEY] is "1": if the
 * tab or the Worker dies mid-parse (how iOS ends a tab short of memory), the page finds the
 * marker on its next load and offers the low-memory fallback instead of trying again.
 * Answers carry window boundaries and number columns only; errors carry a code only.
 */
import type { AppleIndex, AppleWindow } from "./parse";
import { INFLIGHT_KEY } from "./limits";

export type AppleCode = "cancelled" | "unreadable" | "nosignal" | "applelarge" | "worker_failed";

export class AppleImportError extends Error {
  constructor(public code: AppleCode) {
    super(code);
  }
}

export interface AppleSignal { t: Float64Array; v: Float64Array; offset: Float64Array; n: number }
export interface AppleProgress { bytes: number; total: number }

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void; onProgress?: (p: AppleProgress) => void };

/** The marker as found when the page loaded (read once, before any request of this page sets it). */
export function inflightOnLoad(store: Pick<Storage, "getItem"> | null = safeSession()): string | null {
  try { return store?.getItem(INFLIGHT_KEY) === "1" ? "1" : null; } catch { return null; }
}

function safeSession(): Storage | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

export class AppleClient {
  private w: Worker | null = null;
  private pending: Pending | null = null;

  constructor(private workerUrl: string, private makeWorker: (url: string) => Worker = (u) => new Worker(u), private store: Pick<Storage, "setItem" | "removeItem"> | null = safeSession()) {}

  private mark(on: boolean) {
    try { if (on) this.store?.setItem(INFLIGHT_KEY, "1"); else this.store?.removeItem(INFLIGHT_KEY); } catch { /* storage off: no marker */ }
  }

  private worker(): Worker {
    if (this.w) return this.w;
    const w = this.makeWorker(this.workerUrl);
    w.onmessage = (ev: MessageEvent) => {
      const m = ev.data as { type: string; [k: string]: unknown };
      const p = this.pending;
      if (!p) return;
      if (m.type === "progress") { p.onProgress?.({ bytes: m.bytes as number, total: m.total as number }); return; }
      this.pending = null;
      this.mark(false);
      if (m.type === "index") p.resolve({ windows: m.windows, heart_rate_records: m.heart_rate_records, sleep_records: m.sleep_records });
      else if (m.type === "signal") p.resolve({ t: new Float64Array(m.t as ArrayBuffer), v: new Float64Array(m.v as ArrayBuffer), offset: new Float64Array(m.offset as ArrayBuffer), n: m.n });
      else p.reject(new AppleImportError(((m.code as AppleCode) ?? "unreadable")));
    };
    // A Worker that dies (out of memory, a crash) leaves the marker set: the fallback is offered.
    w.onerror = (ev) => { ev.preventDefault?.(); this.reset("worker_failed", true); };
    this.w = w;
    return w;
  }

  private run<T>(msg: unknown, onProgress?: (p: AppleProgress) => void): Promise<T> {
    if (this.pending) this.reset("cancelled");
    return new Promise<T>((resolve, reject) => {
      this.pending = { resolve: resolve as (v: unknown) => void, reject, onProgress };
      this.mark(true);
      this.worker().postMessage(msg);
    });
  }

  index(file: File, onProgress?: (p: AppleProgress) => void): Promise<AppleIndex> {
    return this.run<AppleIndex>({ type: "index", file }, onProgress);
  }

  extract(file: File, w: Pick<AppleWindow, "start" | "end">, onProgress?: (p: AppleProgress) => void): Promise<AppleSignal> {
    return this.run<AppleSignal>({ type: "extract", file, start: w.start, end: w.end }, onProgress);
  }

  /** Stop at once: the Worker is terminated; the pending request rejects with `cancelled`. */
  cancel(): void {
    this.reset("cancelled");
  }

  private reset(code: AppleCode, keepMarker = false) {
    const p = this.pending;
    this.pending = null;
    this.w?.terminate();
    this.w = null;
    if (!keepMarker) this.mark(false);
    p?.reject(new AppleImportError(code));
  }
}
