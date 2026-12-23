/**
 * What a browser error report may keep (REL-510a, #40).
 *
 * A consumer page draws health data, so its error text can quote a reading,
 * a window time or a device name. Its reports keep the error name, the stack
 * frames (file:line:column) and a short page id, and nothing else. The
 * browser reporter (client/lib/clientErrors.ts) sends only those; the Worker
 * (src/internal/stats.ts) applies the same rules again, so an older cached
 * bundle or a hand-made request is covered too.
 *
 * Pure and dependency-free so the client bundle can import it.
 */

// Pages of the maker app. Everything else, known or not, is a consumer page.
const MAKER_PAGE_RE = /^(?:studio|dashboard|wallet|models-[a-z]+|datasets-[a-z]+)$/;

export function isMakerPage(page: unknown): boolean {
  return typeof page === "string" && MAKER_PAGE_RE.test(page);
}

/** Stack frames as "file:line:column" only: no function names, no message. */
export function errorFrames(stack: string | undefined | null, max = 8): string[] {
  if (!stack) return [];
  const out: string[] = [];
  for (const line of stack.split("\n")) {
    const m = /\(?((?:[a-z]+:\/\/)?[^\s()]*?):(\d+):(\d+)\)?\s*$/.exec(line.trim());
    if (!m || !/^\s*at\s|@/.test(line)) continue;
    const file = m[1].replace(/^.*\//, "").replace(/[?#].*$/, "");
    out.push(`${file}:${m[2]}:${m[3]}`);
    if (out.length >= max) break;
  }
  return out;
}

/** An error class name; anything that is not a plain word becomes "Error". */
export function safeErrorName(name: unknown): string {
  return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "Error";
}

// A script file (or none, for a frame in the page itself), line and column.
const FRAME_RE = /^(?:[A-Za-z0-9_-]{1,60}\.m?js)?:\d{1,6}:\d{1,7}$/;

export function safeFrames(frames: unknown, max = 8): string[] {
  if (!Array.isArray(frames)) return [];
  return frames.filter((f): f is string => typeof f === "string" && FRAME_RE.test(f)).slice(0, max);
}

/** First path segment of a page address or id ("/make/?t=1" → "make"), or "other". */
export function pageId(page: unknown): string {
  if (typeof page !== "string") return "other";
  const seg = page.replace(/[?#].*$/, "").split("/").find(Boolean) ?? "home";
  return /^[a-z][a-z-]{0,23}$/.test(seg) ? seg : "other";
}
