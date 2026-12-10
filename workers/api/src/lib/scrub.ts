/**
 * Remove what must never reach a log line or the error tracker from free
 * text (REL-607a, #39): every URL loses its query string and fragment, and
 * path segments that look like ids or tokens become `:id`. Used by the
 * browser error reporter (client/lib/clientErrors.ts) and again by the
 * Worker before it logs or forwards (src/internal/stats.ts), so a client
 * that skips the first pass is still covered.
 *
 * Pure and dependency-free so the client bundle can import it.
 */

const URL_RE = /\b(?:https?|wss?|blob|file):\/\/[^\s"'<>()`]+/gi;
// A relative path carrying a query or fragment, e.g. "/orders/view/?o=abc".
const REL_RE = /(^|[\s"'(=`])(\/[A-Za-z0-9._~%!$&*+,;@\/-]*)([?#][^\s"'<>()`]*)/g;
// Keep a trailing ":line:col" of a stack frame after the query is removed.
const LINECOL_RE = /(:\d+(?::\d+)?)$/;

/** A path segment that identifies a person, order, piece or token. */
export function isIdLike(seg: string): boolean {
  if (/^\d{6,}$/.test(seg)) return true;
  if (seg.length < 8) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return true;
  if (/^(0x)?[0-9a-f]{12,}$/i.test(seg)) return true;
  if (/^[A-Za-z0-9_-]{16,}$/.test(seg) && /\d/.test(seg) && /[A-Za-z]/.test(seg)) return true;
  if (/^GA-[A-Z0-9-]{6,}$/.test(seg) && /\d/.test(seg)) return true;
  return false;
}

export function scrubPath(path: string): string {
  return path.split("/").map((s) => {
    const m = s.match(/^(.*?)(\.[a-z0-9]{1,5})?$/i);
    const base = m ? m[1] : s;
    return isIdLike(base) ? ":id" + (m?.[2] && !/^\.\d/.test(m[2]) ? m[2] : "") : s;
  }).join("/");
}

function scrubOne(raw: string): string {
  // Split off ":line:col" that follows a query (".../a.js?v=1:10:5").
  const q = raw.search(/[?#]/);
  const head = q < 0 ? raw : raw.slice(0, q);
  const tail = q < 0 ? "" : raw.slice(q);
  const lc = q < 0 ? "" : (tail.match(LINECOL_RE)?.[1] ?? "");
  const m = head.match(/^([a-z]+:\/\/[^/]*)(\/.*)?$/i);
  if (!m) return head + lc;
  const path = m[2] ?? "";
  // A line:col directly on the path (no query) stays as it is.
  const plc = path.match(LINECOL_RE);
  const bare = plc ? path.slice(0, -plc[1].length) : path;
  return m[1] + scrubPath(bare) + (plc ? plc[1] : "") + lc;
}

/** Scrub every absolute and relative URL inside `text`. */
export function scrubUrls(text: string): string {
  if (!text) return text;
  return text
    .replace(URL_RE, (u) => scrubOne(u))
    .replace(REL_RE, (_all, pre: string, path: string, rest: string) => pre + scrubPath(path) + (rest.match(LINECOL_RE)?.[1] ?? ""));
}

/** Scrub a single URL down to origin + scrubbed path (no query, no fragment). */
export function scrubUrl(raw: string, base?: string): string {
  try {
    const u = new URL(raw, base);
    return u.origin + scrubPath(u.pathname);
  } catch {
    return scrubPath(raw.split("?")[0].split("#")[0]);
  }
}
