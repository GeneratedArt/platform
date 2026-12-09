#!/usr/bin/env node
// Render _headers.tmpl to <site>/_headers (REL-607a, #39).
// Usage: node scripts/render-headers.mjs [siteDir=_site]
// Env: API_ORIGIN (default https://api.generatedart.com)
//      CSP_MODE   enforce (default) | report-only
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const site = process.argv[2] || "_site";
const api = (process.env.API_ORIGIN || "https://api.generatedart.com").replace(/\/+$/, "");
if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(api)) { console.error(`render-headers: API_ORIGIN must be an origin, got ${api}`); process.exit(2); }
const mode = process.env.CSP_MODE || "enforce";
if (!["enforce", "report-only"].includes(mode)) { console.error(`render-headers: CSP_MODE must be enforce or report-only`); process.exit(2); }

export const consumerCsp = (origin) => [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  `img-src 'self' data: blob: ${origin}`,
  "font-src 'self' https://fonts.gstatic.com",
  `connect-src 'self' ${origin}`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
  `report-uri ${origin}/v1/internal/csp-report`,
].join("; ");

const tmpl = readFileSync(new URL("../_headers.tmpl", import.meta.url), "utf8");
const out = tmpl
  .split("\n").filter((l) => !l.startsWith("#")).join("\n").replace(/^\n+/, "")
  .replaceAll("__CSP_HEADER__", mode === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy")
  .replaceAll("__CONSUMER_CSP__", consumerCsp(api));
writeFileSync(join(site, "_headers"), out);
console.log(`render-headers: wrote ${join(site, "_headers")} (${mode}, api ${api})`);
