/**
 * Read side of the site's single API-base resolver (REL-001, #21).
 *
 * The decision is made once per page by `_includes/ga/api-base.html`, which
 * runs in <head> before any bundle and sets `window.GA_API_BASE`:
 *   - on localhost / 127.0.0.1, `?api=` when present, else http://<host>:8787
 *   - on any other host, the build-time `site.api_base`; `?api=` is ignored
 *
 * Bundles never re-derive the base from the hostname or the query string;
 * they call `resolveApiBase()`. An empty string means the page has no
 * resolver (it is not built from a `ga` layout) and callers must not guess.
 */

declare global {
  interface Window {
    GA_API_BASE?: string;
  }
}

export function normaliseApiBase(base: string | null | undefined): string {
  return String(base ?? "").trim().replace(/\/+$/, "");
}

export function resolveApiBase(): string {
  if (typeof window === "undefined") return "";
  const fromWindow = normaliseApiBase(window.GA_API_BASE);
  if (fromWindow) return fromWindow;
  const body = typeof document !== "undefined" ? document.body : null;
  return normaliseApiBase(body?.dataset.gaApiBase);
}
