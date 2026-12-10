// REL-302 (#44) browser half: the consent panel (client/consumer/consent.ts)
// keyboard-only at 1440, 390 and 320 px. Nothing is pre-ticked; Continue
// stays disabled with its reason beside it until every box is ticked;
// declining leads to one next action; after consent the receipt is on screen
// with "Download receipt" and focus on its heading; the rows written are the
// current text hash with the 18+ declaration; a second gate call asks
// nothing. Fixture page, the real Worker in-process, synthetic guest only.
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
const repo = join(apiDir, "..", "..");
let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {}

const page = (purposes) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fixture</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/assets/css/bootstrap.min.css"><link rel="stylesheet" href="/assets/css/brand.css"><link rel="stylesheet" href="/assets/css/ga-ui.css"></head>
<body data-ga-turnstile-mock="1" data-purposes="${purposes}"><main class="ga-wrap ga-main"><h1>Make</h1><button data-start>Start</button>
<div data-consent-host></div></main><script type="module" src="/fixture.js"></script></body></html>`;

if (!chromium) {
  test("consent panel e2e", { skip: "playwright not installed" }, () => {});
} else {
  const worker = await loadWorker();
  const out = join(mkdtempSync(join(tmpdir(), "ga-consent-")), "fixture.js");
  await build({ entryPoints: [join(apiDir, "test/e2e/fixtures/consent-fixture.ts")], bundle: true, format: "esm", target: "es2022", outfile: out, logLevel: "silent" });
  const JS = readFileSync(out);
  let browser;
  before(async () => (browser = await chromium.launch()));
  after(async () => browser?.close());

  async function open(env, { width = 1440, purposes = "make_artwork" } = {}) {
    const ctx = await browser.newContext({ baseURL: ORIGIN, viewport: { width, height: 900 } });
    const wctx = makeCtx();
    const posts = [];
    await ctx.addInitScript((api) => (window.GA_API_BASE = api), API);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        if (url.pathname === "/fixture.js") return route.fulfill({ body: JS, headers: { "content-type": "text/javascript" } });
        // The layout's real stylesheets (_layouts/ga.html), so widths are the site's.
        if (url.pathname.startsWith("/assets/css/")) return route.fulfill({ body: readFileSync(join(repo, url.pathname)), headers: { "content-type": "text/css" } });
        return route.fulfill({ body: page(purposes), headers: { "content-type": "text/html" } });
      }
      if (url.origin === API) {
        if (req.method() === "POST") posts.push({ path: url.pathname, body: req.postData() });
        const headers = new Headers(await req.allHeaders());
        headers.set("cf-connecting-ip", "198.51.100.9");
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
    const p = await ctx.newPage();
    p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    p.on("console", (m) => m.type() === "error" && console.log("CONSOLE", m.text()));
    await p.goto("/make/");
    await p.waitForFunction(() => document.body.dataset.ready === "1");
    return { ctx, p, posts };
  }
  const envFor = () => makeEnv({ TURNSTILE_MOCK: "1" });
  const focused = (p) => p.evaluate(() => {
    const a = document.activeElement;
    return a ? a.getAttribute("data-consent-purpose") ?? (a.hasAttribute("data-consent-age") ? "age" : a.hasAttribute("data-consent-continue") ? "continue" : a.hasAttribute("data-consent-decline") ? "decline" : a.tagName.toLowerCase() + ":" + (a.textContent || "").trim()) : null;
  });
  // Moves focus with Tab only until the predicate holds (at most 12 presses).
  async function tabTo(p, want) {
    for (let i = 0; i < 12; i++) {
      if ((await focused(p)) === want) return;
      await p.keyboard.press("Tab");
    }
    assert.fail(`never reached ${want}; at ${await focused(p)}`);
  }
  const state = (p) =>
    p.evaluate(() => ({
      ticked: [...document.querySelectorAll("input[type=checkbox]")].map((b) => b.checked),
      disabled: document.querySelector("[data-consent-continue]")?.getAttribute("aria-disabled"),
      reason: document.querySelector("[data-consent-reason]")?.textContent ?? null,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
        ? [...document.querySelectorAll("[data-consent-host] *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => e.tagName + ":" + (e.textContent || "").slice(0, 24)).slice(-3)
        : false,
    }));

  for (const width of [1440, 390, 320]) {
    test(`keyboard only at ${width} px: unticked, disabled with a reason, then the receipt with focus on its heading`, async () => {
      const env = envFor();
      const { ctx, p, posts } = await open(env, { width });
      await p.keyboard.press("Tab"); // Start
      assert.equal(await focused(p), "button:Start");
      await p.keyboard.press("Enter");
      await p.waitForSelector("[data-consent-continue]");
      let s = await state(p);
      assert.deepEqual(s.ticked, [false, false], "nothing pre-ticked");
      assert.equal(s.disabled, "true");
      assert.equal(s.reason, "Tick both boxes to continue.");
      assert.equal(s.overflow, false, "no horizontal scroll");
      assert.equal(env.CONSUMER_DB.count("accounts"), 0, "no session before Continue");

      // Continue with nothing ticked writes nothing.
      await tabTo(p, "continue");
      await p.keyboard.press("Enter");
      assert.equal(posts.length, 0);

      await p.keyboard.press("Shift+Tab");
      await p.keyboard.press("Shift+Tab");
      assert.equal(await focused(p), "make_artwork");
      await p.keyboard.press("Space");
      s = await state(p);
      assert.equal(s.disabled, "true");
      assert.equal(s.reason, "Confirm that you are 18 or older to continue.");
      await tabTo(p, "age");
      await p.keyboard.press("Space");
      s = await state(p);
      assert.deepEqual([s.disabled, s.reason], ["false", ""]);
      await tabTo(p, "continue");
      await p.keyboard.press("Enter");
      await p.waitForSelector("[data-consent-receipt]");
      await p.waitForFunction(() => document.body.dataset.gate === "true");
      assert.equal(await p.evaluate(() => document.activeElement?.hasAttribute("data-consent-receipt")), true, "focus on the receipt heading");
      assert.ok(await p.getByRole("button", { name: "Download receipt" }).isVisible());
      assert.equal((await state(p)).overflow, false);

      const consentPosts = posts.filter((x) => x.path === "/v1/consents");
      assert.equal(consentPosts.length, 1);
      const body = JSON.parse(consentPosts[0].body);
      assert.deepEqual(Object.keys(body).sort(), ["age_18", "locale", "policy_version", "purpose", "text_hash"]);
      const texts = await (await worker.fetch(new Request(`${API}/v1/consents/texts?locale=en`), env, makeCtx())).json();
      assert.equal(body.text_hash, texts.texts.find((t) => t.purpose === "make_artwork").text_hash);
      const rows = env.CONSUMER_DB.q("SELECT purpose, event_type, age_declared_18, text_hash FROM consent_events");
      assert.deepEqual(rows.map((r) => ({ ...r })), [{ purpose: "make_artwork", event_type: "given", age_declared_18: 1, text_hash: body.text_hash }]);
      assert.equal(env.CONSUMER_DB.q("SELECT kind FROM accounts")[0].kind, "guest");

      // A second gate call asks nothing and writes nothing.
      await p.evaluate(() => (document.querySelector("[data-consent-host]").innerHTML = ""));
      await p.click("[data-start]");
      await p.waitForFunction(() => document.body.dataset.gate === "true");
      assert.equal(await p.locator("[data-consent-continue]").count(), 0);
      assert.equal(posts.filter((x) => x.path === "/v1/consents").length, 1);
      await ctx.close();
    });
  }

  test("declining: one next action, focus on its heading, nothing recorded", async () => {
    const env = envFor();
    const { ctx, p, posts } = await open(env, { width: 320 });
    await p.click("[data-start]");
    await p.waitForSelector("[data-consent-decline]");
    await p.focus("[data-consent-decline]");
    await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.body.dataset.gate === "false");
    assert.equal(await p.evaluate(() => document.activeElement?.hasAttribute("data-consent-declined")), true);
    const actions = await p.locator("[data-consent-host] a, [data-consent-host] button").allTextContents();
    assert.deepEqual(actions, ["Try an example"]);
    assert.equal(await p.locator("[data-consent-host] a").getAttribute("href"), "/make/?example");
    assert.equal(posts.length, 0);
    assert.equal(env.CONSUMER_DB.count("consent_events"), 0);
    await ctx.close();
  });

  test("two purposes: every box and the 18+ box are needed; one event per purpose", async () => {
    const env = envFor();
    const { ctx, p } = await open(env, { purposes: "make_artwork,keep_recipe" });
    await p.click("[data-start]");
    await p.waitForSelector("[data-consent-continue]");
    assert.equal((await state(p)).reason, "Tick every box to continue.");
    await p.check('[data-consent-purpose="make_artwork"]');
    await p.check("[data-consent-age]");
    assert.equal((await state(p)).reason, "Tick the box above to continue.");
    await p.check('[data-consent-purpose="keep_recipe"]');
    await p.click("[data-consent-continue]");
    await p.waitForFunction(() => document.body.dataset.gate === "true");
    assert.deepEqual(env.CONSUMER_DB.q("SELECT purpose FROM consent_events ORDER BY purpose").map((r) => r.purpose), ["keep_recipe", "make_artwork"]);
    assert.equal(await p.locator(".ga-receipt").count(), 2);
    await ctx.close();
  });
}
