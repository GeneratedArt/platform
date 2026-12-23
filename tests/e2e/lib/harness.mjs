// Shared Playwright harness for site tests (session 03: REL-001 #21,
// REL-602 #38, REL-607a #39). Serves a built Jekyll `_site` from a local
// HTTP server and opens it under a production-like hostname (`site.test`,
// mapped to 127.0.0.1 by a Chromium host-resolver rule) or under localhost.
// Every request that is not for the site itself is intercepted, recorded and
// answered by a mock API, so no test reaches the network.
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const ROOT = resolve(new URL("../../..", import.meta.url).pathname);
export const SITE_DIR = process.env.SITE_DIR || join(ROOT, "_site");
export const PROD_HOST = "site.test";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".map": "application/json",
  ".ico": "image/x-icon", ".txt": "text/plain", ".xml": "application/xml", ".csv": "text/csv",
};

/**
 * Parse a Cloudflare-style `_headers` file: blocks of a path pattern (with
 * `*` splats) followed by indented `Name: value` lines. `! Name` drops a
 * header set by an earlier rule; it is kept as [name, null].
 */
export function parseHeaders(text) {
  const rules = [];
  let cur = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: [] }; rules.push(cur); continue; }
    if (cur && line.trim().startsWith("! ")) { cur.headers.push([line.trim().slice(2).trim(), null]); continue; }
    const i = line.indexOf(":");
    if (cur && i > 0) cur.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  return rules.map((r) => ({ ...r, re: new RegExp("^" + r.pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$") }));
}

/** The headers `rules` give a path: every matching rule in order; a header set twice is joined, as Cloudflare does. */
export function headersFor(rules, path) {
  const h = {};
  for (const r of rules) if (r.re.test(path)) for (const [k, v] of r.headers) {
    const name = k.toLowerCase();
    if (v === null) delete h[name];
    else h[name] = name in h ? `${h[name]}, ${v}` : v;
  }
  return h;
}

/** Static server with the same pretty-URL and 404 fallback rules as the Worker's assets, applying `_headers` when present, or `headers` (the text of another `_headers`). */
export function serveSite(dir = SITE_DIR, { headers: headersText } = {}) {
  if (!existsSync(join(dir, "index.html"))) throw new Error(`${dir} has no index.html; run jekyll build first`);
  const rules = headersText !== undefined ? parseHeaders(headersText) : existsSync(join(dir, "_headers")) ? parseHeaders(readFileSync(join(dir, "_headers"), "utf8")) : [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let p = decodeURIComponent(url.pathname);
    let file = join(dir, p);
    if (!file.startsWith(dir)) { res.writeHead(400).end(); return; }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    else if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
    let status = 200;
    if (!existsSync(file)) { file = join(dir, "404.html"); status = 404; }
    const headers = { "content-type": TYPES[extname(file)] || "application/octet-stream", ...headersFor(rules, p) };
    res.writeHead(status, headers);
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, port: server.address().port, close: () => new Promise((r) => server.close(r)) })));
}

export async function launch() {
  return chromium.launch({ args: [`--host-resolver-rules=MAP ${PROD_HOST} 127.0.0.1`] });
}

/** Default mock API: signed out, empty lists. Override per path with `routes`. */
export function mockApi(routes = {}) {
  return (url, method) => {
    const key = `${method} ${url.pathname}`;
    if (routes[key]) return routes[key];
    if (routes[url.pathname]) return routes[url.pathname];
    if (url.pathname === "/v1/me") return { status: 401, json: { error: "unauthenticated" } };
    return { status: 200, json: {} };
  };
}

/**
 * New page whose every off-site request is recorded in `log` and answered by
 * `api`. Requests for the site origin go to the real static server.
 */
export async function openPage(browser, { siteOrigin, api = mockApi(), viewport, reducedMotion, hasTouch, bypassCSP = false } = {}) {
  // bypassCSP only for tools injected by tests (axe); CSP tests leave it off.
  const context = await browser.newContext({ viewport, reducedMotion, hasTouch, isMobile: !!hasTouch, bypassCSP });
  const page = await context.newPage();
  const log = [];
  const siteLog = [];
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === siteOrigin) { siteLog.push({ url: req.url(), path: url.pathname, type: req.resourceType() }); return route.continue(); }
    log.push({ url: req.url(), origin: url.origin, method: req.method(), path: url.pathname, body: req.postData(), headers: await req.allHeaders() });
    const reply = api(url, req.method()) || { status: 404, json: {} };
    const origin = siteOrigin;
    return route.fulfill({
      status: reply.status ?? 200,
      contentType: reply.contentType ?? "application/json",
      headers: { "access-control-allow-origin": origin, "access-control-allow-credentials": "true",
        "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS" },
      body: reply.bytes ?? JSON.stringify(reply.json ?? {}),
    });
  });
  return { context, page, log, siteLog };
}

/** Wait until the network has been quiet for `ms` (pages mount on timers). */
export async function settle(page, ms = 400) {
  await page.waitForLoadState("load");
  await page.waitForTimeout(ms);
}
