// REL-205 (#72) browser tests: the connect panel's states against the REL-203 mock provider.
//
// Real Chromium; the real Worker bundle in-process for https://api.generatedart.com; the
// /make/ shell is a harness page (S03 owns the real shell) that mounts the panel exactly as
// docs/contracts/connect-make.md says, with the real ga-ui, ga-make and picker CSS. Every
// navigation to the provider and back is a real browser navigation. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";
import { loadWorker, loadModule, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedAccount, seedSession } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";

const API = "https://api.generatedart.com";
const KEY = "connect-state-key-for-tests-0123456789abcdef";
const REPO = join(apiDir, "..", "..");

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch {}

if (!playwright) {
  test("connect-make e2e", { skip: "playwright not installed" }, () => {});
} else {
  const worker = await loadWorker();
  const { connectApp, mockProvider } = await loadModule("test/helpers/connect-app.ts", "connect-app-make");
  const { inviteCodeHash } = await loadModule("src/connect/handlers.ts", "connect-handlers-make");
  const bundle = (await build({ entryPoints: [join(apiDir, "test/browser/connect-harness.ts")], bundle: true, format: "esm", write: false, target: "es2020" })).outputFiles[0].text;
  const css = ["ga-ui.css", "ga-make.css", "ga-window-picker.css", "ga-connect.css"].map((f) => readFileSync(join(REPO, "assets/css", f), "utf8")).join("\n");
  const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>make harness</title><style>${css}</style></head>
<body><main class="ga-wrap"><h1>Make</h1>
<div role="tablist"><button type="button" id="make-import-card" class="gk-entry">Import</button><button type="button" id="make-connect-card" class="gk-entry">Connect</button></div>
<section id="gk-panel-wear" aria-label="Connect"></section><p id="series-out"></p></main>
<script type="module" src="/__harness/connect.js"></script></body></html>`;

  let chromium;
  before(async () => { chromium = await playwright.chromium.launch(); });
  after(async () => { await chromium?.close(); });

  const envFor = () => makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONNECT_STATE_KEY: KEY, CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API, CONNECT_MOCK: "1",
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
  async function open(env, v, { width = 1280, data, provider, connectHandler, browser = chromium, touch = false } = {}) {
    const ctx = await browser.newContext({ baseURL: ORIGIN, viewport: { width, height: 900 }, hasTouch: touch });
    const wctx = makeCtx();
    const seen = [];
    const redirects = [];
    await ctx.addInitScript(([api, d, p]) => { window.GA_API_BASE = api; if (d) window.GA_MOCK_DATA = d; if (p) window.GA_PROVIDER = p; }, [API, data ?? null, provider ?? null]);
    await ctx.addCookies([{ name: "__Host-ga_c", value: v.token, domain: "api.generatedart.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      seen.push(`${req.method()} ${url.origin}${url.pathname}`);
      if (url.origin === ORIGIN) {
        if (url.pathname === "/__harness/connect.js") return route.fulfill({ status: 200, body: bundle, headers: { "content-type": "text/javascript" } });
        if (url.pathname === "/make/") return route.fulfill({ status: 200, body: HTML, headers: { "content-type": "text/html" } });
        return route.fulfill({ status: 404, body: "" });
      }
      if (url.origin === API) {
        const headers = new Headers(await req.allHeaders());
        const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
        const target = connectHandler && url.pathname.startsWith("/v1/connect") ? connectHandler : worker;
        const res = await target.fetch(new Request(req.url(), { method: req.method(), headers, body, redirect: "manual" }), env, wctx);
        await wctx.flush();
        const out = {};
        res.headers.forEach((val, k) => { if (k !== "set-cookie") out[k] = val; });
        const sc = res.headers.getSetCookie();
        if (sc.length) out["set-cookie"] = sc.join("\n");
        // Chromium behind this sandbox's proxy does not follow a 3xx that route.fulfill returns
        // for a navigation; the redirect is replayed as one location.replace (same cookies).
        const loc = res.headers.get("location");
        if (req.isNavigationRequest() && res.status >= 300 && res.status < 400 && loc) {
          redirects.push([res.status, loc]);
          delete out.location;
          out["content-type"] = "text/html";
          return route.fulfill({ status: 200, headers: out, body: `<!doctype html><script>location.replace(${JSON.stringify(loc)})</script>` });
        }
        return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
      }
      return route.abort();
    });
    const page = await ctx.newPage();
    return { ctx, page, seen, redirects };
  }

  const state = (page) => page.locator("#gk-panel-wear").getAttribute("data-connect-state");
  const waitState = (page, s) => page.waitForFunction((x) => document.querySelector("#gk-panel-wear")?.dataset.connectState === x, s);
  const activeId = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("data-connect-heading") !== null && "heading" || document.activeElement?.tagName);
  const rows = (env) => env.CONSUMER_DB.raw.prepare("SELECT * FROM connect_attempts").all().map((r) => ({ ...r }));

  /** From /make/ with a live consent: leaving → mock provider → choose `scenario` → back on /make/. */
  async function goViaProvider(page, scenario) {
    await page.goto("/make/");
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: scenario, exact: true }).click();
  }

  test("granted, keyboard only: consent → leaving → provider → picker; focus, status, no connect param; read ends the grant", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page } = await open(env, v);
    await page.goto("/make/");
    await waitState(page, "consent");
    assert.equal(await activeId(page), "heading");
    await page.keyboard.press("Tab"); // age checkbox
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab"); // Agree and continue
    await page.keyboard.press("Enter");
    await waitState(page, "leaving");
    assert.deepEqual(await page.locator("[data-leaving-scopes] li").allTextContents(), ["Heart rate (synthetic)", "Sleep (synthetic)", "Workouts (synthetic)"]);
    assert.match(await page.locator("#gk-panel-wear").textContent(), /We ask for read access to one window\. Your browser reads it directly; we do not store a token or the data\./);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-leaving-continue")), true);
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(`${ORIGIN}/make/`);
    await waitState(page, "windows");
    assert.equal(new URL(page.url()).search, "", "no connect parameter left in the address bar");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-picker-heading")), true);
    await page.waitForFunction(() => /windows found/.test(document.querySelector("[data-connect-status]")?.textContent ?? ""));
    // Choose the first window by keyboard and continue.
    await page.locator("input[type=radio]").first().focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Make the artwork" }).focus();
    await page.keyboard.press("Enter");
    await waitState(page, "done");
    const s = await page.evaluate(() => window.__series);
    assert.equal(s.source_class, "connect");
    assert.ok(s.n > 100, `readings: ${s.n}`);
    // After the read the grant is ended (after_import) and no token is anywhere in the page's storage.
    await page.waitForFunction(() => true);
    for (let i = 0; i < 20 && rows(env)[0].status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([rows(env)[0].status, rows(env)[0].revoke_reason], ["revoked", "after_import"]);
    const stored = await page.evaluate(async () => {
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      return JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie, dbs });
    });
    assert.ok(!/mt\./.test(stored), "no mock token in storage, cookies or IndexedDB names");
    await ctx.close();
  });

  test("failure states: denied, error and partial each show one primary action; Try again → Connect card; Import instead → Import card", async () => {
    for (const [scenario, st, heading] of [["denied", "denied", "You did not allow access."], ["error", "error", "The connection did not work."], ["partial", "partial", "Some access was not granted."]]) {
      const env = envFor();
      const v = await visitor(env, { consent: true });
      const { ctx, page } = await open(env, v);
      await goViaProvider(page, scenario);
      await page.waitForURL(`${ORIGIN}/make/`);
      await waitState(page, st);
      assert.equal(await page.locator("[data-connect-heading]").textContent(), heading);
      assert.equal(await page.locator(".gk-connect-actions .ga-btn--ink").count(), 1, `${scenario}: one primary action`);
      await page.waitForFunction((x) => document.querySelector("[data-connect-status]")?.textContent === x, heading);
      if (st === "partial") {
        assert.match(await page.locator("#gk-panel-wear").innerText(), /did not allow sleep\.\s+Workouts only/);
        await page.locator("[data-partial-continue]").click();
        await waitState(page, "windows");
        assert.equal(await page.locator("[data-window^=n]").count(), 0, "no nights without sleep access");
        assert.ok((await page.locator("[data-window^=w]").count()) > 0);
      } else if (st === "denied") {
        await page.locator("[data-import-instead]").click();
        assert.equal(await activeId(page), "make-import-card");
      } else {
        await page.locator("[data-try-again]").click();
        await page.waitForFunction(() => document.activeElement?.id === "make-connect-card");
      }
      await ctx.close();
    }
  });

  test("reload after a grant: expired with Reconnect (the spent code is refused, outcome from the token answer)", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    await page.goto("/make/?connect=returned"); // what a reload of the returned page sends
    await waitState(page, "expired");
    await page.locator("[data-reconnect]").waitFor();
    assert.equal(new URL(page.url()).search, "");
    await ctx.close();
  });

  test("invite-only: invite screen and no /start until a code is redeemed; not_listed → reopening /make/ shows the abandoned notice", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const inviteOnly = { ...mockProvider, access: "invite_only" };
    const app = connectApp({ providers: () => [inviteOnly] });
    const { ctx, page, seen } = await open(env, v, { connectHandler: { fetch: (r, e, c) => app.fetch(r, e, c) } });
    await page.goto("/make/");
    await waitState(page, "invite");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    await page.locator("[data-invite-code]").fill("wrong-code");
    await page.locator("[data-invite-submit]").click();
    await page.locator("[data-invite-error]", { hasText: "did not work" }).waitFor();
    const code = "INVITE-" + randomBytes(4).toString("hex");
    env.CONSUMER_DB.raw.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES (?, 'mock', ?, ?)").run(randomBytes(8).toString("hex"), await inviteCodeHash(KEY, code), 1);
    await page.locator("[data-invite-code]").fill(code);
    await page.locator("[data-invite-submit]").click();
    await waitState(page, "leaving");
    assert.equal(seen.some((x) => x.includes("/start")), false, "still no /start before Continue");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "not_listed", exact: true }).click();
    await page.getByText("This app is not available to your account.").waitFor();
    await page.goto("/make/"); // the person comes back on their own
    await waitState(page, "abandoned");
    assert.equal(await page.locator(".gk-connect-actions .ga-btn--ink").textContent(), "Import a file instead");
    await ctx.close();
  });

  test("consent declined: Not now makes no /start call, creates no attempt, returns focus to the Connect card", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page, seen } = await open(env, v);
    await page.goto("/make/");
    await waitState(page, "consent");
    assert.equal(await page.locator("[data-consent-agree]").isDisabled(), true);
    await page.locator("[data-consent-not-now]").click();
    assert.equal(await activeId(page), "make-connect-card");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    assert.equal(rows(env).length, 0);
    await ctx.close();
  });

  test("data states: no_device, empty, stale, timezone and partial_data", async () => {
    const cases = [
      ["no_device", "nodevice", /no wearable linked/],
      ["empty", "empty", /No nights or workouts yet/],
      ["stale", "stale", /The newest data is from \w+day \d+ \w+\. Sync the device app, then refresh\./],
      ["timezone", "windows", /crosses a change of UTC offset/],
      ["partial_data", "windows", /Choose one window/],
    ];
    for (const [data, st, text] of cases) {
      const env = envFor();
      const v = await visitor(env, { consent: true });
      const { ctx, page } = await open(env, v, { data });
      await goViaProvider(page, "granted");
      await waitState(page, st);
      assert.match(await page.locator("#gk-panel-wear").textContent(), text, data);
      if (data === "stale") assert.equal(await page.locator("[data-refresh]").count(), 1);
      if (data === "empty") { await page.locator("[data-another-source]").click(); assert.equal(await activeId(page), "make-connect-card"); }
      if (data === "no_device") assert.equal(await page.locator(".gk-connect-actions .ga-btn--ink").textContent(), "Import a file instead");
      if (data === "timezone") assert.match(await page.locator("[data-window=n1]").textContent(), /UTC\+1.*UTC\+2|\+01:00.*\+02:00/);
      if (data === "partial_data") {
        await page.locator("input[type=radio]").first().check();
        await page.getByRole("button", { name: "Make the artwork" }).click();
        await waitState(page, "done");
        assert.ok((await page.evaluate(() => window.__series.n)) > 50);
      }
      await ctx.close();
    }
  });

  test("a 401 while reading (mock revoked_401): expired with Reconnect; the row ends as provider_401", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v, { data: "revoked_401" });
    await goViaProvider(page, "granted");
    await waitState(page, "expired");
    await page.locator("[data-reconnect]").waitFor();
    for (let i = 0; i < 20 && rows(env)[0].revoke_reason !== "provider_401"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(rows(env)[0].revoke_reason, "provider_401");
    await ctx.close();
  });

  for (const width of [390, 320]) {
    test(`narrow ${width}px (Chromium, touch): one column, no horizontal scroll, controls ≥ 44 px`, async () => {
      for (const [consent, st, data] of [[false, "consent"], [true, "leaving"], [true, "stale", "stale"], [true, "windows"]]) {
        const env = envFor();
        const v = await visitor(env, { consent });
        const { ctx, page } = await open(env, v, { width, touch: true, data });
        if (st === "consent" || st === "leaving") { await page.goto("/make/"); await waitState(page, st); }
        else { await goViaProvider(page, "granted"); await waitState(page, st); }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `${st}: horizontal overflow ${overflow}px`);
        const small = await page.evaluate(() => [...document.querySelectorAll("#gk-panel-wear button, #gk-panel-wear a.ga-btn, #gk-panel-wear input[type=checkbox], #gk-panel-wear input[type=radio]")]
          .filter((e) => e.offsetParent !== null)
          .map((e) => { const r = (e.closest("label") ?? e).getBoundingClientRect(); const lab = e.id ? document.querySelector(`label[for="${e.id}"]`)?.getBoundingClientRect() : null; return { t: e.textContent?.trim() || e.getAttribute("type"), h: Math.max(r.height, lab?.height ?? 0) }; })
          .filter((x) => x.h < 44));
        assert.deepEqual(small, [], `${st}: controls under 44 px`);
        await ctx.close();
      }
    });
  }
}
