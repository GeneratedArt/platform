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
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";

const API = "https://api.generatedart.com";
let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {}

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title></head>
<body data-ga-turnstile-mock="1"><main data-flow><h1 tabindex="-1">Make</h1><p data-current></p>
<button data-go="1">1</button><button data-go="2">2</button><button data-go="3" data-style="geo">3</button><button data-go="4">4</button>
<button data-capture>Capture</button><button data-clear>Clear this device</button></main><script type="module" src="/fixture.js"></script></body></html>`;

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

  async function newContext(env, html = HTML) {
    const ctx = await browser.newContext({ baseURL: ORIGIN });
    const wctx = makeCtx();
    const calls = [];
    await ctx.addInitScript((api) => (window.GA_API_BASE = api), API);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        if (url.pathname === "/fixture.js") return route.fulfill({ body: JS, headers: { "content-type": "text/javascript" } });
        return route.fulfill({ body: html, headers: { "content-type": "text/html" } });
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

  test("signed in at /account/ first, then /make/: the steps save to the member's account; no guest session, cookie unchanged", async () => {
    const env = envFor();
    const acct = seedMember(env.CONSUMER_DB, "maker-member@example.com");
    const s = seedSession(env.CONSUMER_DB, acct);
    const { ctx, calls } = await newContext(env);
    await ctx.addCookies([{ name: "__Host-ga_c", value: s.token, url: API, secure: true, httpOnly: true, sameSite: "Lax" }]);
    const page = await ctx.newPage();
    await page.goto("/make/");
    await page.waitForFunction(() => document.body.dataset.draftState);
    await page.click('[data-go="2"]');
    await saved(page, 2);
    await page.click('[data-go="3"]');
    await saved(page, 3);
    assert.equal(calls.filter((c) => c === "POST /v1/session/guest").length, 0, "no guest session for a member");
    assert.deepEqual(env.CONSUMER_DB.q("SELECT id, kind FROM accounts").map((r) => [r.id, r.kind]), [[acct, "member"]], "no guest account");
    assert.deepEqual(env.CONSUMER_DB.q("SELECT account_id, step FROM drafts").map((r) => [r.account_id, r.step]), [[acct, 3]]);
    const cookie = (await ctx.cookies(API)).find((c) => c.name === "__Host-ga_c");
    assert.equal(cookie?.value, s.token, "the member cookie is kept");
    assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM sessions")[0].n, 1);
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

  test("own piece started on someone else's ?d= link: a new draft id, the notice gone, saved, and Back and reload stay on it; an example or nothing changes nothing", async () => {
    const env = envFor();
    const foreign = "00000000-0000-4000-8000-000000000000";
    // As on /make/: the notice has its own place above the flow.
    const { ctx, calls } = await newContext(env, HTML.replace("<main data-flow>", "<main data-flow><div data-notice></div>"));
    const bodies = [];
    ctx.on("request", (r) => bodies.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`));
    const page = await ctx.newPage();
    await page.goto(`/make/?d=${foreign}#step-3`);
    await page.waitForFunction(() => document.body.dataset.draftState === "other_device");
    const go = (n) => page.evaluate((n) => document.querySelector(`[data-go="${n}"]`).click(), n);
    const shown = () => page.evaluate(() => /Return to your original tab/.test(document.querySelector("[data-notice]").textContent));

    await page.evaluate(() => (document.body.dataset.empty = "1"));
    await go(2);
    await saved(page, 2);
    await page.evaluate(() => delete document.body.dataset.empty);
    await go(3); // an example
    await saved(page, 3);
    assert.equal(await idbCount(page), 0, "an example or nothing chosen saves nothing here");
    assert.equal(await shown(), true);
    assert.equal(new URL(page.url()).searchParams.get("d"), foreign);
    assert.ok(!calls.some((c) => c.startsWith("POST") || c.startsWith("PUT")), "nothing was sent");

    await page.evaluate(() => (document.body.dataset.own = "1"));
    await go(2);
    await saved(page, 2);
    assert.equal(await shown(), false, "the other-tab notice is gone");
    assert.equal(await page.evaluate(() => document.body.dataset.draftState), "fresh");
    const id = new URL(page.url()).searchParams.get("d");
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.notEqual(id, foreign);
    assert.deepEqual((await idbAll(page)).map((d) => [d.draft_id, d.step]), [[id, 2]]);
    assert.deepEqual(env.CONSUMER_DB.q("SELECT draft_id, step FROM drafts").map((r) => [r.draft_id, r.step]), [[id, 2]]);
    await go(3);
    await saved(page, 3);

    await page.goBack();
    await page.waitForFunction(() => document.body.dataset.step === "2");
    await page.goBack();
    await page.waitForFunction(() => document.body.dataset.step === "1");
    assert.equal(new URL(page.url()).searchParams.get("d"), id, "Back never returns to the other person's link");
    await page.goForward();
    await page.waitForFunction(() => document.body.dataset.step === "2");
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.draftState === "restored");
    assert.equal(await page.textContent("[data-current]"), "step 2 · geo");
    assert.ok(!bodies.some((b) => b.startsWith("P") && b.includes(foreign)), "the other person's id was never sent");
    await ctx.close();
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
  const idbAll = (page) =>
    page.evaluate(
      () =>
        new Promise((res) => {
          const r = indexedDB.open("ga-make", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("draft", { keyPath: "draft_id" });
          r.onsuccess = () => {
            const q = r.result.transaction("draft").objectStore("draft").getAll();
            q.onsuccess = () => {
              res(q.result);
              r.result.close();
            };
          };
        }),
    );

  test("REL-306 (#52): the capture chosen for Keep survives a reload with its Keep key; Clear this device forgets the key", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    await page.goto("/make/");
    await page.click("[data-capture]");
    const cap = await page.evaluate(() => document.body.dataset.capture);
    assert.match(cap, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await page.click('[data-go="2"]');
    await saved(page, 2);
    // S05's Keep step mints its key under ga.keep.<capture_id> (a guest here: no owner yet).
    const key = await page.evaluate((c) => { const v = crypto.randomUUID(); sessionStorage.setItem(`ga.keep.${c}`, v); return v; }, cap);
    const [rec] = await idbAll(page);
    assert.deepEqual([rec.schema_version, rec.capture_id], [2, cap]);

    await page.reload();
    await page.waitForFunction(() => document.body.dataset.draftState === "restored");
    assert.equal(await page.evaluate(() => document.body.dataset.capture), cap, "same capture after reload");
    assert.equal(await page.evaluate((c) => sessionStorage.getItem(`ga.keep.${c}`), cap), key, "so the Keep retry replays the same key");

    await page.click("[data-clear]");
    await page.waitForFunction(() => document.body.dataset.cleared === "1");
    assert.equal(await page.evaluate((c) => sessionStorage.getItem(`ga.keep.${c}`), cap), null);
    await ctx.close();
  });

  test("REL-306 (#52): a version 1 draft saved before this change is restored and re-saved as version 2 with nothing lost", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    await page.goto("/make/");
    const id = "6f1c2a4e-1b2c-4d3e-8f40-0123456789ab";
    const v1 = { draft_id: id, schema_version: 1, entry_path: "import", is_sample: false, style_id: "geo", step: 2, recipe: [0.2, 0.4, 0.6, 0.8], provenance: { source_class: "import", duration_band: "7–8 h" }, capture_time: 42, engine_version: "e2e", updated_at: Date.now(), expires_at: Date.now() + 86400000 };
    await page.evaluate(
      (rec) =>
        new Promise((res) => {
          const r = indexedDB.open("ga-make", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("draft", { keyPath: "draft_id" });
          r.onsuccess = () => {
            const t = r.result.transaction("draft", "readwrite");
            t.objectStore("draft").put(rec);
            t.oncomplete = () => { r.result.close(); res(); };
          };
        }),
      v1,
    );
    await page.goto(`/make/?d=${id}#step-2`);
    await page.waitForFunction(() => document.body.dataset.draftState === "restored");
    assert.equal(await page.evaluate(() => document.body.dataset.restoredVersion), "1");
    assert.equal(await page.textContent("[data-current]"), "step 2 · geo");
    assert.equal(await page.evaluate(() => document.body.dataset.capture ?? null), null, "no capture_id in a v1 record");
    await page.click('[data-go="4"]');
    await saved(page, 4);
    const all = await idbAll(page);
    assert.equal(all.length, 1, "the same record, not a second one");
    const [rec] = all;
    assert.equal(rec.draft_id, id);
    assert.equal(rec.schema_version, 2);
    assert.deepEqual(rec.recipe, v1.recipe);
    assert.equal(rec.style_id, "geo");
    assert.equal("capture_id" in rec, false);
    await ctx.close();
  });

  test("storage unavailable (IndexedDB blocked): the flow goes on in tab memory; nothing is persisted, no guest, no server row, no ?d=", async () => {
    const env = envFor();
    const { ctx, calls } = await newContext(env);
    await ctx.addInitScript(() => {
      const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
      Object.defineProperty(window, "indexedDB", { configurable: true, get: () => ({ open: blocked, deleteDatabase: blocked }) });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/make/");
    await page.waitForFunction(() => document.body.dataset.draftState);
    assert.equal(await page.evaluate(() => document.body.dataset.draftState), "fresh");
    await page.click('[data-go="2"]');
    await page.waitForFunction(() => document.body.dataset.saveFailed === "2");
    await page.click('[data-go="3"]');
    await page.waitForFunction(() => document.body.dataset.saveFailed === "3");
    assert.equal(await page.textContent("[data-current]"), "step 3 · geo", "the visitor keeps working");
    assert.equal(new URL(page.url()).searchParams.has("d"), false, "no link to a draft that does not exist");
    assert.equal(env.CONSUMER_DB.count("accounts"), 0, "no guest without something to keep");
    assert.equal(env.CONSUMER_DB.count("drafts"), 0);
    assert.equal(calls.filter((c) => c.startsWith("POST") || c.startsWith("PUT")).length, 0);
    assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("ga.keep")).length), 0);
    // Clear this device still answers.
    await page.click("[data-clear]");
    await page.waitForFunction(() => document.body.dataset.cleared === "1");
    assert.deepEqual(errors, [], "no uncaught error");
    await ctx.close();
  });
}
