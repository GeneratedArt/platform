// Shared routing for browser tests: https://generatedart.com serves the
// built _site, https://api.generatedart.com goes to an in-process Worker,
// every other host is aborted and recorded.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { createRequire } from "node:module";
import { makeCtx, ORIGIN } from "../helpers/app.mjs";
import { apiDir } from "../helpers/d1.mjs";

export const SITE = join(apiDir, "..", "..", "_site");
export const API = "https://api.generatedart.com";
export { ORIGIN };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".map": "application/json", ".json": "application/json" };

export function playwright() {
  try {
    return createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
}

export async function routedContext(browser, { worker, env, ip = "203.0.113.9", turnstileMock = true, rewrite = null, viewport = null }) {
  const ctx = await browser.newContext({ baseURL: ORIGIN, ...(viewport ? { viewport } : {}) });
  const wctx = makeCtx();
  const stray = [];
  const calls = [];
  await ctx.addInitScript(
    (api) => {
      window.GA_API_BASE = api;
    },
    API,
  );
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN) {
      let p = join(SITE, decodeURIComponent(url.pathname));
      if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "index.html");
      if (!existsSync(p)) return route.fulfill({ status: 404, body: "not found" });
      let body = readFileSync(p);
      // In the page itself, as the site key is: the sign-in page reads it as soon as it has the session.
      if (turnstileMock && extname(p) === ".html") body = Buffer.from(body.toString("utf8").replace("<body ", '<body data-ga-turnstile-mock="1" '));
      if (rewrite && extname(p) === ".html") body = Buffer.from(rewrite(url.pathname, body.toString("utf8")));
      return route.fulfill({ status: 200, body, headers: { "content-type": TYPES[extname(p)] ?? "application/octet-stream" } });
    }
    if (url.origin === API) {
      calls.push({ method: req.method(), path: url.pathname, body: req.postData() });
      const headers = new Headers(await req.allHeaders());
      // Playwright WebKit hands intercepted requests over before it attaches cookies (Chromium attaches
      // them, and its run checks real cookie sending). In WebKit only, add the context's cookies.
      if (process.env.GA_BROWSER === "webkit" && !headers.has("cookie")) {
        const jar = await ctx.cookies(req.url());
        if (jar.length) headers.set("cookie", jar.map((c) => `${c.name}=${c.value}`).join("; "));
      }
      headers.set("cf-connecting-ip", ip);
      const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
      const res = await worker.fetch(new Request(req.url(), { method: req.method(), headers, body }), env, wctx);
      await wctx.flush();
      const out = {};
      res.headers.forEach((v, k) => k !== "set-cookie" && (out[k] = v));
      const sc = res.headers.getSetCookie();
      if (sc.length) out["set-cookie"] = sc.join("\n");
      return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
    }
    stray.push(url.host);
    return route.abort();
  });
  return { ctx, stray, calls };
}

// The shared ga layout loads Google Fonts on every page.
export const LAYOUT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
