// Shared browser harness for the connect tests (REL-205 #72, REL-608b #74).
//
// Real Chromium; the real Worker bundle in-process for https://api.generatedart.com; the
// /make/ shell is a harness page (S03 owns the real shell) that mounts the panel exactly as
// docs/contracts/connect-make.md says, with the real ga-ui, ga-make and picker CSS. Every
// navigation to the provider and back is a real browser navigation. Synthetic data only.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { build } from "esbuild";
import { loadWorker, loadModule, makeCtx, caller, ORIGIN } from "./app.mjs";
import { makeEnv, seedAccount, seedSession } from "./env.mjs";
import { apiDir } from "./d1.mjs";

export const API = "https://api.generatedart.com";
export const KEY = "connect-state-key-for-tests-0123456789abcdef";
const REPO = join(apiDir, "..", "..");
// REL-202: the shell passes the stage statement from _data/ga_copy.yml; the harness does the same.
// Bases older than REL-202 on main have no _data/ga_copy.yml; the statement is the same text.
const COPY_FILE = join(REPO, "_data/ga_copy.yml");
const STAGE_CONNECT = existsSync(COPY_FILE)
  ? JSON.parse(readFileSync(COPY_FILE, "utf8").match(/^\s+connect:\s*(".*")\s*$/m)[1])
  : "We ask for read access to one window. Your browser reads it directly; we do not store a token or the data.";

const SITE = join(REPO, "_site");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".map": "application/json" };
/** True when the Jekyll build holds S03's /make/ with the connect mount point. */
export const siteReady = () => existsSync(join(SITE, "make/index.html")) && readFileSync(join(SITE, "make/index.html"), "utf8").includes("data-connect-picker-host");
function siteFile(pathname) {
  let f = join(SITE, decodeURIComponent(pathname));
  if (!f.startsWith(SITE)) return null;
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
  return existsSync(f) ? f : null;
}

/**
 * Builds the harness once; `chromium()` returns the launched browser (set by the caller's before()).
 * `opts.site`: serve the real Jekyll build (`_site`, S03's /make/ shell) instead of the harness page.
 */
export async function connectHarness(chromium, extraEnv = {}, opts = {}) {
  const worker = await loadWorker();
  const { connectApp, mockProvider } = await loadModule("test/helpers/connect-app.ts", "connect-app-make");
  const { inviteCodeHash } = await loadModule("src/connect/handlers.ts", "connect-handlers-make");
  const bundle = (await build({ entryPoints: [join(apiDir, "test/browser/connect-harness.ts")], bundle: true, format: "esm", write: false, target: "es2020" })).outputFiles[0].text;
  const css = ["ga-ui.css", "ga-make.css", "ga-window-picker.css", "ga-connect.css"].map((f) => readFileSync(join(REPO, "assets/css", f), "utf8")).join("\n");
  const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>make harness</title><style>${css}</style></head>
<body><main class="ga-wrap" data-copy-connect="${STAGE_CONNECT.replace(/"/g, "&quot;")}"><h1>Make</h1>
<div role="tablist"><button type="button" id="make-import-card" class="gk-entry">Import</button><button type="button" id="make-connect-card" class="gk-entry">Connect</button></div>
<section id="gk-panel-wear" aria-label="Connect"></section><p id="series-out"></p></main>
<script type="module" src="/__harness/connect.js"></script></body></html>`;

  const envFor = (o = {}) => makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONNECT_STATE_KEY: KEY, CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API, CONNECT_MOCK: "1", ...extraEnv, ...o,
  });

  async function visitor(env, { consent = false } = {}) {
    const acct = seedAccount(env.CONSUMER_DB);
    const s = seedSession(env.CONSUMER_DB, acct);
    if (consent) {
      const call = caller(worker, env);
      const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
      const text = t.texts.find((x) => x.purpose === "make_artwork");
      assert.equal((await call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose: "make_artwork", policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } })).status, 201);
    }
    return { acct, token: s.token };
  }

  /** Context with ORIGIN → harness, API → Worker (or a connectApp for /v1/connect*). */
  async function open(env, v, { width = 1280, data, provider, connectHandler, browser = chromium(), touch = false, extra } = {}) {
    const ctx = await browser.newContext({ baseURL: ORIGIN, viewport: { width, height: 900 }, hasTouch: touch });
    const wctx = makeCtx();
    const seen = [];
    const exchanges = [];
    const redirects = [];
    await ctx.addInitScript(([api, d, p]) => { window.GA_API_BASE = api; if (d) window.GA_MOCK_DATA = d; if (p) window.GA_PROVIDER = p; }, [API, data ?? null, provider ?? null]);
    await ctx.addCookies([{ name: "__Host-ga_c", value: v.token, domain: "api.generatedart.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      seen.push(`${req.method()} ${url.origin}${url.pathname}`);
      if (url.origin === ORIGIN) {
        if (opts.site) {
          const f = siteFile(url.pathname);
          if (!f) return route.fulfill({ status: 404, body: "" });
          return route.fulfill({ status: 200, body: readFileSync(f), headers: { "content-type": TYPES[extname(f)] ?? "application/octet-stream" } });
        }
        if (url.pathname === "/__harness/connect.js") return route.fulfill({ status: 200, body: bundle, headers: { "content-type": "text/javascript" } });
        if (url.pathname === "/make/") return route.fulfill({ status: 200, body: HTML, headers: { "content-type": "text/html" } });
        return route.fulfill({ status: 404, body: "" });
      }
      if (url.origin === API) {
        const headers = new Headers(await req.allHeaders());
        // Playwright WebKit hands intercepted requests over before it attaches cookies (Chromium attaches them,
        // and its job checks real cookie sending). In WebKit only, add the context's cookies for this URL.
        if (process.env.GA_BROWSER === "webkit" && !headers.has("cookie")) {
          const jar = await ctx.cookies(req.url());
          if (jar.length) headers.set("cookie", jar.map((c) => `${c.name}=${c.value}`).join("; "));
        }
        const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
        const target = connectHandler && url.pathname.startsWith("/v1/connect") ? connectHandler : worker;
        const res = await target.fetch(new Request(req.url(), { method: req.method(), headers, body, redirect: "manual" }), env, wctx);
        await wctx.flush();
        const out = {};
        res.headers.forEach((val, k) => { if (k !== "set-cookie") out[k] = val; });
        const sc = res.headers.getSetCookie();
        if (sc.length) out["set-cookie"] = sc.join("\n");
        const raw = Buffer.from(await res.arrayBuffer());
        // The privacy check reads these. WebKit does not surface a body for a response that
        // route.fulfill produced, so the bytes are kept here, where the Worker answered.
        exchanges.push({
          method: req.method(),
          pathname: url.pathname,
          search: url.search,
          post: ["GET", "HEAD"].includes(req.method()) ? "" : (req.postData() ?? ""),
          body: raw.toString("utf8"),
        });
        // Chromium behind this sandbox's proxy does not follow a 3xx that route.fulfill returns
        // for a navigation; the redirect is replayed as one location.replace (same cookies).
        const loc = res.headers.get("location");
        if (req.isNavigationRequest() && res.status >= 300 && res.status < 400 && loc) {
          redirects.push([res.status, loc]);
          delete out.location;
          out["content-type"] = "text/html";
          return route.fulfill({ status: 200, headers: out, body: `<!doctype html><script>location.replace(${JSON.stringify(loc)})</script>` });
        }
        return route.fulfill({ status: res.status, headers: out, body: raw });
      }
      // Other origins (e.g. a stand-in for the provider's own pages and API) when the test serves them.
      if (extra && (await extra(route, url, req))) return;
      return route.abort();
    });
    const page = await ctx.newPage();
    return { ctx, page, seen, exchanges, redirects };
  }

  // The panel root carries data-connect-state: #gk-panel-wear in the harness, [data-connect-host] on /make/.
  const state = (page) => page.locator("[data-connect-state]").first().getAttribute("data-connect-state");
  const waitState = async (page, s) => {
    try {
      await page.waitForFunction((x) => document.querySelector("[data-connect-state]")?.dataset.connectState === x, s, { timeout: 15000 });
    } catch (e) {
      const got = await page.evaluate(() => ({ url: location.href, state: document.querySelector("[data-connect-state]")?.dataset.connectState ?? null, heading: document.querySelector("[data-connect-heading]")?.textContent ?? null })).catch(() => null);
      throw new Error(`waiting for connect state ${s}: ${JSON.stringify(got)}`, { cause: e });
    }
  };
  /** On the real /make/, the panel mounts when the Connect card is chosen. */
  const enterConnect = async (page) => { if (opts.site) await page.locator('button[data-path="connect"]').click(); };
  const activeId = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("data-connect-heading") !== null && "heading" || document.activeElement?.tagName);
  const rows = (env) => env.CONSUMER_DB.raw.prepare("SELECT * FROM connect_attempts").all().map((r) => ({ ...r }));

  /** From /make/ with a live consent: leaving → mock provider → choose `scenario` → back on /make/. */
  async function goViaProvider(page, scenario) {
    await page.goto("/make/");
    await enterConnect(page);
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: scenario, exact: true }).click();
  }

  return { worker, connectApp, mockProvider, inviteCodeHash, envFor, visitor, open, state, waitState, activeId, rows, goViaProvider, enterConnect };
}
