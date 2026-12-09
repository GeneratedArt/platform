// REL-102 (#42) browser half: draft survives reload, steps are history
// entries, a ?d= link in another browser shows "Return to your original
// tab", Clear this device empties both sides, expiry purges. Uses a fixture
// page that wires client/consumer/make-draft.ts the way make.ts will, the
// real Worker in-process and routed hosts. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { loadWorker, makeCtx, ORIGIN } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";

const API = "https://api.generatedart.com";
let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {}

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title></head>
<body data-ga-turnstile-mock="1"><main data-flow><h1 tabindex="-1">Make</h1><p data-current></p>
<button data-go="1">1</button><button data-go="2">2</button><button data-go="3" data-style="geo">3</button><button data-go="4">4</button>
<button data-clear>Clear this device</button></main><script type="module" src="/fixture.js"></script></body></html>`;

if (!chromium) {
  test("make-draft e2e", { skip: "playwright not installed" }, () => {});
} else {
  const worker = await loadWorker();
  const out = join(mkdtempSync(join(tmpdir(), "ga-fixture-")), "fixture.js");
  await build({ entryPoints: [join(apiDir, "test/e2e/fixtures/make-draft-fixture.ts")], bundle: true, format: "esm", target: "es2022", outfile: out, logLevel: "silent" });
  const JS = readFileSync(out);
  let browser;
  before(async () => (browser = await chromium.launch()));
  after(async () => browser?.close());

  const envFor = () => makeEnv({ TURNSTILE_MOCK: "1" });

  async function newContext(env) {
    const ctx = await browser.newContext({ baseURL: ORIGIN });
    const wctx = makeCtx();
    const calls = [];
    await ctx.addInitScript((api) => (window.GA_API_BASE = api), API);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        if (url.pathname === "/fixture.js") return route.fulfill({ body: JS, headers: { "content-type": "text/javascript" } });
        return route.fulfill({ body: HTML, headers: { "content-type": "text/html" } });
      }
      if (url.origin === API) {
        calls.push(`${req.method()} ${url.pathname}`);
        const headers = new Headers(await req.allHeaders());
        headers.set("cf-connecting-ip", "198.51.100.7");
        const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
        const res = await worker.fetch(new Request(req.url(), { method: req.method(), headers, body }), env, wctx);
        await wctx.flush();
        const h = {};
        res.headers.forEach((v, k) => k !== "set-cookie" && (h[k] = v));
        const sc = res.headers.getSetCookie();
        if (sc.length) h["set-cookie"] = sc.join("\n");
        return route.fulfill({ status: res.status, headers: h, body: Buffer.from(await res.arrayBuffer()) });
      }
      return route.abort();
    });
    return { ctx, calls };
  }
  const saved = (page, s) => page.waitForFunction((s) => document.body.dataset.saved === String(s), s);
  const idbCount = (page) =>
    page.evaluate(
      () =>
        new Promise((res) => {
          const r = indexedDB.open("ga-make", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("draft", { keyPath: "draft_id" });
          r.onsuccess = () => {
            const q = r.result.transaction("draft").objectStore("draft").count();
            q.onsuccess = () => {
              res(q.result);
              r.result.close();
            };
          };
        }),
    );

  test("no session on load; first step creates a guest; reload restores the step; Back moves one step", async () => {
    const env = envFor();
    const { ctx, calls } = await newContext(env);
    const page = await ctx.newPage();
    await page.goto("/make/");
    await page.waitForFunction(() => document.body.dataset.draftState);
    assert.equal(env.CONSUMER_DB.count("accounts"), 0, "nothing created on page load");
    assert.equal(calls.filter((c) => c.startsWith("POST")).length, 0);

    await page.click('[data-go="2"]');
    await saved(page, 2);
    await page.click('[data-go="3"]');
    await saved(page, 3);
    const url = new URL(page.url());
    const id = url.searchParams.get("d");
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(url.hash, "#step-3");
    assert.equal(env.CONSUMER_DB.q("SELECT kind FROM accounts")[0].kind, "guest");
    const row = env.CONSUMER_DB.q("SELECT draft_id, step, style_id FROM drafts")[0];
    assert.deepEqual([row.draft_id, row.step, row.style_id], [id, 3, "geo"]);
    assert.equal(calls.filter((c) => c === "POST /v1/session/guest").length, 1, "one guest session for many steps");

    await page.reload();
    await page.waitForFunction(() => document.body.dataset.draftState === "restored");
    assert.equal(await page.textContent("[data-current]"), "step 3 · geo");

    await page.goBack();
    await page.waitForFunction(() => document.body.dataset.step === "2");
    await page.goForward();
    await page.waitForFunction(() => document.body.dataset.step === "3");
    await ctx.close();
  });

  test("the ?d= link in another browser: 'Return to your original tab', heading focused, nothing saved there", async () => {
    const env = envFor();
    const a = await newContext(env);
    const pa = await a.ctx.newPage();
    await pa.goto("/make/");
    await pa.click('[data-go="2"]');
    await saved(pa, 2);
    const link = pa.url();

    const b = await newContext(env);
    const pb = await b.ctx.newPage();
    await pb.goto(link);
    await pb.waitForFunction(() => document.body.dataset.draftState === "other_device");
    assert.equal(await pb.evaluate(() => document.activeElement?.textContent), "Return to your original tab");
    assert.equal(await pb.locator("h1").count(), 1);
    assert.equal(await idbCount(pb), 0);
    assert.equal(env.CONSUMER_DB.count("accounts"), 1, "the second browser created nothing");
    await a.ctx.close();
    await b.ctx.close();
  });

  test("Clear this device: IndexedDB empty, server draft gone, ?d= dropped; expired records are purged on load", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    await page.goto("/make/");
    await page.click('[data-go="2"]');
    await saved(page, 2);
    assert.equal(await idbCount(page), 1);
    await page.click("[data-clear]");
    await page.waitForFunction(() => document.body.dataset.cleared === "1");
    assert.equal(await idbCount(page), 0);
    assert.equal(env.CONSUMER_DB.count("drafts"), 0);
    assert.equal(new URL(page.url()).searchParams.has("d"), false);

    await page.click('[data-go="2"]');
    await saved(page, 2);
    await page.evaluate(
      () =>
        new Promise((res) => {
          const r = indexedDB.open("ga-make", 1);
          r.onsuccess = () => {
            const s = r.result.transaction("draft", "readwrite").objectStore("draft");
            s.getAll().onsuccess = (e) => {
              for (const rec of e.target.result) s.put({ ...rec, expires_at: 1 });
            };
            s.transaction.oncomplete = () => {
              r.result.close();
              res();
            };
          };
        }),
    );
    await page.reload(); // same URL + hash: goto would be a same-document navigation
    await page.waitForFunction(() => document.body.dataset.draftState === "other_device");
    assert.equal(await idbCount(page), 0, "expired record deleted on load");
    await ctx.close();
  });
}
