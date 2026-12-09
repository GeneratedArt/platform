/**
 * ga-boot.js — the API-base resolver (REL-001, #21) as an external, classic
 * (non-module) script, so pages need no inline script and a CSP of
 * `script-src 'self'` holds (REL-607a, #39).
 *
 * Loaded in <head> by _includes/ga/api-base.html, right after
 *   <meta name="ga-api-base" content="{{ site.api_base }}">
 * It runs before any page script and sets window.GA_API_BASE:
 *   - localhost / 127.0.0.1: `?api=` when present, else http://<host>:8787
 *   - any other host: the meta value; the query string is never read
 * Bundles that read body[data-ga-api-base] get the same value: it is set
 * when parsing ends (readyState "interactive"), which is before module
 * scripts run.
 */
(function () {
  const h = location.hostname;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="ga-api-base"]');
  let base = meta?.content || "";
  if (h === "localhost" || h === "127.0.0.1") {
    base = new URLSearchParams(location.search).get("api") || "http://" + h + ":8787";
  }
  const resolved = base.replace(/\/+$/, "");
  (window as Window & { GA_API_BASE?: string }).GA_API_BASE = resolved;
  const mark = () => { if (document.body) document.body.dataset.gaApiBase = resolved; };
  if (document.body) mark();
  else document.addEventListener("readystatechange", mark, { once: true });
})();
