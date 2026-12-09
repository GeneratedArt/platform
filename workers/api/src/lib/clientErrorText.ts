// REL-510a (GeneratedArt/platform#40): what a browser error report may put in
// the Worker log and the error tracker. A message or stack can quote anything
// the page held (a sample value, a window time, a device label), and URL
// scrubbing alone keeps that text, so only structure is kept:
//   message → the error class ("TypeError"), never its free text;
//   stack   → frame locations (scrubbed file, line and column), at most 20;
//   page    → the top-level section ("/make/"), never deeper segments.
import { scrubUrl } from "./scrub";

const CLASS_RE = /^\s*([A-Z][A-Za-z0-9]*(?:Error|Exception))\b/;
const FRAME_RE = /((?:[a-z][a-z0-9+.-]*:\/\/[^\s()]+|\/[^\s():]+|[A-Za-z0-9_.-]+\.(?:m?js|ts|jsx|tsx)))(?::(\d{1,6}):(\d{1,6}))/gi;
const SECTION_RE = /^\/([a-z0-9-]{1,40})(?:\/|$)/i;

export function clientErrorMessage(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "(no message)";
  return raw.match(CLASS_RE)?.[1] ?? "(redacted)";
}

export function clientErrorStack(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const frames: string[] = [];
  for (const m of raw.slice(0, 4000).matchAll(FRAME_RE)) {
    const file = /^[a-z][a-z0-9+.-]*:\/\//i.test(m[1]) ? scrubUrl(m[1]) : m[1].replace(/^.*\//, "");
    frames.push(`at ${file}:${m[2]}:${m[3]}`);
    if (frames.length >= 20) break;
  }
  return frames.length ? frames.join("\n") : null;
}

export function clientErrorPage(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  let path = raw.slice(0, 200);
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    return null;
  }
  path = path.split(/[?#]/)[0];
  if (path === "/" || path === "") return "/";
  const m = path.match(SECTION_RE);
  return m ? `/${m[1].toLowerCase()}/` : null;
}
