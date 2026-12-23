#!/usr/bin/env node
// Render _headers.tmpl to <site>/_headers (REL-607a #39, REL-607b #98).
// Usage: node scripts/render-headers.mjs [siteDir=_site]
// Env: API_ORIGIN    (default https://api.generatedart.com)
//      CSP_MODE      enforce (default) | report-only: consumer pages
//      SITE_CSP_MODE report-only (default) | enforce: every other page
//      RPC_ORIGIN    chain RPC that /mint/ reads (default https://sepolia.base.org,
//                    the origin of GA_RPC_URL in workers/api/wrangler.toml)
//      TURNSTILE_SITE_KEY  set: the pages that show the Turnstile widget may load
//                    it. The command takes it from the built account page, so the
//                    one setting is `turnstile_site_key` in _config.yml.
//      CONNECT_GOOGLE_CSP  1: /make/ may read https://health.googleapis.com, which the
//                    page calls directly (REL-204, #71). Unset or 0: it may not. Set it
//                    where CONNECT_GOOGLE_HEALTH_MODE lets someone connect.
//      SITE_NOINDEX  1 adds X-Robots-Tag: noindex, nofollow to every route (staging)
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TURNSTILE = "https://challenges.cloudflare.com";
const GOOGLE_HEALTH = "https://health.googleapis.com";
const consumerCsp = (api, turnstile = false, google = false) => [
  "default-src 'none'",
  `script-src 'self'${turnstile ? ` ${TURNSTILE}` : ""}`,
  ...(turnstile ? [`frame-src ${TURNSTILE}`] : []),
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  `img-src 'self' data: blob: ${api}`,
  "font-src 'self'",
  `connect-src 'self' ${api}${google ? ` ${GOOGLE_HEALTH}` : ""}`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
  `report-uri ${api}/v1/internal/csp-report`,
].join("; ");

// Maker and public pages. Inline style stays (see #98). Images may come from
// any https host: makers set their avatar and cover as an https address.
const siteCsp = (api, { connect = "", frame = "", ancestors = "'none'" } = {}) => [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  `media-src 'self' blob: ${api}`,
  "font-src 'self'",
  `connect-src 'self' ${api}${connect && ` ${connect}`}`,
  `frame-src 'self'${frame && ` ${frame}`}`,
  "worker-src 'self' blob:",
  `frame-ancestors ${ancestors}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `report-uri ${api}/v1/internal/csp-report`,
].join("; ");
// Gateways that serve frozen artwork: client/mint.ts and token-detail.ts, and src/db/frozen.ts for the embed.
const DWEB = "https://*.ipfs.dweb.link";
const FROZEN = "https://*.ipfs.w3s.link https://gateway.pinata.cloud";

const origin = (name, value) => {
  const v = value.replace(/\/+$/, "");
  if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v)) throw new Error(`${name} must be an origin, got ${v}`);
  return v;
};
const headerFor = (name, mode) => {
  if (!["enforce", "report-only"].includes(mode)) throw new Error(`${name} must be enforce or report-only`);
  return mode === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
};

const flag = (name, v = "") => {
  if (!["", "0", "1"].includes(v)) throw new Error(`${name} must be 1 or 0`);
  return v === "1";
};

/** The text of `_headers` for the given environment. */
export function renderHeaders(env = {}) {
  const api = origin("API_ORIGIN", env.API_ORIGIN || "https://api.generatedart.com");
  const rpc = origin("RPC_ORIGIN", env.RPC_ORIGIN || "https://sepolia.base.org");
  // The sketch runtime keeps the policy of its own <meta> tag; only the header can say who may frame it.
  const preview = readFileSync(new URL("../studio/preview/index.html", import.meta.url), "utf8").match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].replace(/;\s*$/, "");
  const values = {
    __CSP_HEADER__: headerFor("CSP_MODE", env.CSP_MODE || "enforce"),
    __SITE_CSP_HEADER__: headerFor("SITE_CSP_MODE", env.SITE_CSP_MODE || "report-only"),
    __CONSUMER_CSP__: consumerCsp(api),
    __CONSUMER_FORM_CSP__: consumerCsp(api, !!env.TURNSTILE_SITE_KEY),
    __MAKE_CSP__: consumerCsp(api, !!env.TURNSTILE_SITE_KEY, flag("CONNECT_GOOGLE_CSP", env.CONNECT_GOOGLE_CSP)),
    __SITE_CSP__: siteCsp(api),
    __MINT_CSP__: siteCsp(api, { connect: rpc, frame: DWEB }),
    __TOKEN_CSP__: siteCsp(api, { frame: DWEB }),
    __EMBED_CSP__: siteCsp(api, { frame: FROZEN, ancestors: "*" }),
    __PREVIEW_CSP__: `${preview}; frame-ancestors 'self'`,
  };
  const text = readFileSync(new URL("../_headers.tmpl", import.meta.url), "utf8")
    .split("\n").filter((l) => !l.startsWith("#")).join("\n").trim()
    .replace(/__[A-Z_]+__/g, (k) => { if (!(k in values)) throw new Error(`unknown placeholder ${k}`); return values[k]; });
  return text.split(/\n{2,}/).map((block) => {
    const [path, ...lines] = block.split("\n");
    if (path === "/*") return [path, ...lines, ...(env.SITE_NOINDEX === "1" ? ["  X-Robots-Tag: noindex, nofollow"] : [])].join("\n");
    // Drop what `/*` set before setting it again. Both CSP names: the two switches can differ.
    const names = new Set(lines.map((l) => l.trim().split(":")[0]).flatMap((n) => (n.startsWith("Content-Security-Policy") ? ["Content-Security-Policy", "Content-Security-Policy-Report-Only"] : [n])));
    return [path, ...[...names].map((n) => `  ! ${n}`), ...lines].join("\n");
  }).join("\n\n") + "\n";
}

/** The site key the pages were built with ("" when none). */
export function siteKeyOf(site) {
  const html = readFileSync(join(site, "account/index.html"), "utf8");
  return /<body[^>]*\sdata-ga-turnstile-sitekey="([^"]+)"/.exec(html)?.[1] ?? "";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const site = process.argv[2] || "_site";
  let text;
  try { text = renderHeaders({ ...process.env, TURNSTILE_SITE_KEY: siteKeyOf(site) }); } catch (e) { console.error(`render-headers: ${e.message}`); process.exit(2); }
  writeFileSync(join(site, "_headers"), text);
  console.log(`render-headers: wrote ${join(site, "_headers")} (consumer ${process.env.CSP_MODE || "enforce"}, rest of site ${process.env.SITE_CSP_MODE || "report-only"})`);
}
