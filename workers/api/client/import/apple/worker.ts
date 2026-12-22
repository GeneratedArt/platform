/**
 * Apple export Worker (REL-209b, #75). Same-origin postMessage only; it makes no request.
 *   main → worker  { type: "index", file } | { type: "extract", file, start, end }
 *   worker → main  { type: "progress", bytes, total }
 *                  { type: "index", windows, heart_rate_records, sleep_records }
 *                  { type: "signal", t, v, offset, n }   (ArrayBuffers transferred)
 *                  { type: "error", code }               (a code only: never a name or value)
 * Cancel is the page terminating this Worker. The page sets sessionStorage ga.apple.inflight
 * before posting and clears it on any answer, so a tab killed mid-parse is seen on reload.
 */
import { extractHeartRate, indexExport } from "./parse";
import { AppleError } from "./zip";

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data as { type: "index" | "extract"; file: File; start?: number; end?: number };
  const onProgress = (bytes: number, total: number) => self.postMessage({ type: "progress", bytes, total });
  try {
    if (m.type === "index") {
      const ix = await indexExport(m.file, { onProgress });
      self.postMessage({ type: "index", ...ix });
    } else {
      const r = await extractHeartRate(m.file, { start: m.start ?? 0, end: m.end ?? 0 }, { onProgress });
      self.postMessage({ type: "signal", t: r.t.buffer, v: r.v.buffer, offset: r.offset.buffer, n: r.n }, [r.t.buffer, r.v.buffer, r.offset.buffer]);
    }
  } catch (e) {
    self.postMessage({ type: "error", code: e instanceof AppleError ? e.code : "unreadable" });
  }
};
