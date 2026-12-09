// REL-005 (#29) spike Worker entry: real bindings → makeHandler deps.
// STAGING ONLY. Built by `npm run build` (inlines the engine page).
import puppeteer from "@cloudflare/puppeteer";
import { makeHandler } from "./worker.mjs";
import { presignUrl } from "./presign.mjs";
import { PAGE_HTML } from "./page.generated.mjs";

const RENDER_TIMEOUT_MS = 10 * 60 * 1000;

function deps(env) {
  return {
    now: () => Date.now(),
    randomId: () => crypto.randomUUID().replace(/-/g, "").slice(0, 24),
    bucket: env.CONSUMER_BUCKET,
    kv: env.SPIKE_KV,
    presign: (key, ttl) => presignUrl({
      host: `${env.R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`,
      path: `/${env.CONSUMER_BUCKET_NAME}/${key}`,
      accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, expires: ttl,
    }),
    async renderInBrowser(p, { uploadUrl, uploadToken }) {
      const t0 = Date.now();
      const browser = await puppeteer.launch(env.BROWSER, { keep_alive: 600000 });
      let closeReason = null;
      browser.on("disconnected", () => { closeReason ??= "disconnected"; });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(new URL("/spike/render-page/", env.SPIKE_ORIGIN).href);
        await page.waitForFunction(() => !!window.__engineRef);
        // the page holds the fixtures; only an id crosses the control connection
        const r = await page.evaluate((j) => window.__engineRef.renderFixture(j), { recipe_id: p.recipe_id, style: p.style, steps: p.steps, width: p.width, height: p.height });
        const headers = p.upload === "worker" ? { authorization: `Bearer ${uploadToken}` } : {};
        const up = await page.evaluate((u, h) => window.__engineRef.uploadLast(u, h), uploadUrl, headers);
        if (up.status < 200 || up.status >= 300) throw new Error(`upload returned ${up.status}`);
        return { sha256_pixels: r.sha256_pixels, sha256_file: up.sha256_file, bytes: up.bytes, browser_version: await browser.version(), session_ms: Date.now() - t0, close_reason: closeReason };
      } finally {
        await browser.close().catch(() => {});
      }
    },
  };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/spike/render-page/") {
      return new Response(PAGE_HTML, { headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    }
    return makeHandler(deps(env))(req, env);
  },
};
