// REL-109 (#47) browser tests for /account/ and /account/privacy/.
//
// Real Chromium, real built pages (run `bundle exec jekyll build` at the repo
// root and `npm run build:account` first), real Worker bundle in-process.
// Both hosts are routed inside the browser: https://generatedart.com serves
// _site/, https://api.generatedart.com goes to worker.fetch with the node
// D1/KV shims and the mock mail transport. Any other request is aborted and
// recorded, so the test also proves the pages call no third party.
// Synthetic addresses only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { createRequire } from "node:module";
import { loadWorker, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";

const SITE = join(apiDir, "..", "..", "_site");
const API = "https://api.generatedart.com";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".map": "application/json", ".json": "application/json" };

// Playwright is preinstalled globally in the dev/cloud image; CI that lacks
// it skips with a reason instead of failing.
let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {}

if (!chromium) {
  test("account e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "index.html"))) {
  test("account e2e", { skip: "_site/account missing: run `bundle exec jekyll build` at the repo root" }, () => {});
} else {
  const worker = await loadWorker();
  let browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => {
    await browser?.close();
  });

  const envFor = () =>
    makeEnv({ TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });

  async function newContext(env) {
    const ctx = await browser.newContext({ baseURL: ORIGIN });
    const wctx = makeCtx();
    const stray = [];
    await ctx.addInitScript((api) => {
      window.GA_API_BASE = api;
    }, API);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        let p = join(SITE, decodeURIComponent(url.pathname));
        if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "index.html");
        if (!existsSync(p)) return route.fulfill({ status: 404, body: "not found" });
        let body = readFileSync(p);
        if (extname(p) === ".html") body = Buffer.from(body.toString("utf8").replace("<body ", '<body data-ga-turnstile-mock="1" '));
        return route.fulfill({ status: 200, body, headers: { "content-type": TYPES[extname(p)] ?? "application/octet-stream" } });
      }
      if (url.origin === API) {
        const headers = new Headers(await req.allHeaders());
        headers.set("cf-connecting-ip", "203.0.113.9");
        const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
        const res = await worker.fetch(new Request(req.url(), { method: req.method(), headers, body }), env, wctx);
        await wctx.flush();
        const out = {};
        res.headers.forEach((v, k) => {
          if (k !== "set-cookie") out[k] = v;
        });
        const sc = res.headers.getSetCookie();
        if (sc.length) out["set-cookie"] = sc.join("\n");
        return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
      }
      stray.push(url.host);
      return route.abort();
    });
    return { ctx, stray };
  }

  async function latestCode(env, email) {
    const row = env.CONSUMER_DB.q("SELECT text AS t FROM mail_mock_outbox WHERE to_address = ? ORDER BY rowid DESC LIMIT 1", email)[0];
    return row ? /\b(\d{6})\b/.exec(row.t)[1] : null;
  }

  const focusedText = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");

  async function signIn(page, env, email) {
    await page.goto("/account/");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    const code = await latestCode(env, email);
    assert.ok(code, "a code was mailed through the mock transport");
    return code;
  }

  test("signed out → email → wrong code → right code: home with focus on h1, survives reload, sign out", async () => {
    const env = envFor();
    const { ctx, stray } = await newContext(env);
    const page = await ctx.newPage();
    const code = await signIn(page, env, "buyer@example.com");
    // Focus moved to the code field's heading/step on the step change.
    const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");
    await page.getByLabel("6-digit code").fill(wrong);
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByRole("alert").filter({ hasText: "not right" }).waitFor();
    await page.getByLabel("6-digit code").fill(code.slice(0, 3) + " " + code.slice(3));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
    assert.equal(await focusedText(page), "Your account");
    await page.getByText("Signed in as buyer@example.com").waitFor();
    assert.equal(await page.getByText("NOT OPEN YET").count(), 2, "orders and connections are flagged off");
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.locator("main").count(), 1);
    assert.equal(await page.evaluate(() => location.href), `${ORIGIN}/account/`, "no id, email or code in the URL");
    const cookies = await ctx.cookies(API);
    const c = cookies.find((x) => x.name === "__Host-ga_c");
    assert.ok(c && c.httpOnly && c.secure && c.sameSite === "Lax" && c.path === "/");
    assert.equal(await page.evaluate(() => document.cookie.includes("ga_c")), false, "cookie not readable from script");

    await page.reload();
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email address").waitFor();
    assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM sessions WHERE revoked_at IS NULL")[0].n, 0);
    await page.reload();
    await page.getByLabel("Email address").waitFor();
    // The shared ga layout loads Google Fonts on every page (tracked in the
    // #125 host list); the account pages add no other host.
    const LAYOUT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
    assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), [], "no third-party requests beyond the layout's fonts");
    await ctx.close();
  });

  test("expired and reused codes show their own state; the email step stays recoverable", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    const code = await signIn(page, env, "late@example.com");
    env.CONSUMER_DB.raw.prepare("UPDATE email_challenges SET expires_at = 1").run();
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByRole("alert").filter({ hasText: "run out" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Verify" }).count(), 0, "no Verify on a dead code");
    await page.getByRole("button", { name: "Use a different email address" }).click();
    await page.getByLabel("Email address").waitFor();
    await ctx.close();
  });

  test("Send a new code sends one to the same address, which the page shows; a reload forgets the address; the header follows the sign-in", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    await page.clock.install();
    const first = await signIn(page, env, "typo.check@example.com");
    const sent = () => env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address = 'typo.check@example.com'")[0].n;
    await page.getByText("typo.check@example.com", { exact: true }).waitFor();
    const resend = page.getByRole("button", { name: "Send a new code" });
    assert.equal(await resend.isDisabled(), true, "not within the minute");
    await page.clock.runFor(61_000);
    await page.getByLabel("6-digit code").fill("12");
    // Refused: said so, the step stays with what was typed.
    await page.route(`${API}/v1/auth/email/start`, (r) => r.fulfill({ status: 429, contentType: "application/json", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-expose-headers": "retry-after", "retry-after": "40" }, body: '{"error":"rate_limited"}' }), { times: 1 });
    await resend.click();
    await page.getByRole("alert").filter({ hasText: "Too many requests. Wait 40 seconds" }).waitFor();
    assert.equal(await page.getByLabel("6-digit code").inputValue(), "12");
    assert.equal(await resend.isDisabled(), true);
    assert.equal(sent(), 1);
    await page.clock.runFor(41_000);
    await resend.click();
    await page.getByRole("status").filter({ hasText: "a new code is on its way" }).waitFor();
    assert.equal(sent(), 2, "one more code, to the same address");
    assert.equal(await page.evaluate(() => document.activeElement.id), "ga-signin-code");
    assert.ok(!page.url().includes("typo"));
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage })), /typo/, "the address is not stored");
    const second = await latestCode(env, "typo.check@example.com");
    if (first !== second) {
      await page.getByLabel("6-digit code").fill(first);
      await page.getByRole("button", { name: "Verify" }).click();
      await page.getByRole("alert").filter({ hasText: "not right" }).waitFor();
    }
    await page.reload();
    await page.getByLabel("6-digit code").waitFor();
    assert.equal(await resend.count(), 0, "no resend without an address");
    await page.getByRole("button", { name: "Enter your email address again" }).waitFor();
    await page.getByLabel("6-digit code").fill(second);
    const header = page.locator("[data-ga-header]");
    await header.getByRole("link", { name: "Account" }).waitFor();
    assert.equal(await header.getByRole("link", { name: "Your pieces" }).count(), 0, "signed out");
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
    await header.getByRole("link", { name: "Account", exact: true }).waitFor();
    await header.getByRole("link", { name: "Your pieces" }).waitFor(); // no reload needed
    await ctx.close();
  });

  test("five wrong codes: the locked state says so, offers no Verify, focus moves to the message; nothing signs in", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    const code = await signIn(page, env, "locked@example.com");
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    const verifyOnce = async () => {
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/v1/auth/email/verify");
      await page.getByLabel("6-digit code").fill(wrong);
      await page.getByRole("button", { name: "Verify" }).click();
      return (await answered).status();
    };
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(await verifyOnce());
      await page.getByRole("alert").filter({ hasText: "not right" }).waitFor();
    }
    statuses.push(await verifyOnce());
    assert.deepEqual(statuses, [400, 400, 400, 400, 429]);
    await page.getByRole("alert").filter({ hasText: "after 5 tries" }).waitFor();
    assert.equal(await focusedText(page), "This code no longer works after 5 tries. Send a new one.", "focus on the message: the field is disabled");
    await page.getByRole("heading", { name: "Too many tries for this code." }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Verify" }).count(), 0, "no Verify on a locked code");
    assert.ok(await page.getByLabel("6-digit code").isDisabled(), "the field is disabled");
    assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM sessions")[0].n, 0);
    const html = await page.content();
    assert.ok(!html.includes(code) && !page.url().includes("locked%40") && !page.url().includes("locked@"), "no code or address in the page or URL");
    await ctx.close();
  });

  test("privacy: consent listed, withdraw announces and keeps focus in the status region; clear this device", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    const code = await signIn(page, env, "privacy@example.com");
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();

    // Give a consent through the same session, as the Keep flow would.
    const t = await page.evaluate(async (api) => (await fetch(`${api}/v1/consents/texts?locale=en`, { credentials: "include" })).json(), API);
    const text = t.texts.find((x) => x.purpose === "make_artwork");
    const given = await page.evaluate(
      async ([api, body]) => (await fetch(`${api}/v1/consents`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status,
      [API, { purpose: "make_artwork", policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" }],
    );
    assert.equal(given, 201);

    await page.goto("/account/privacy/");
    await page.getByRole("heading", { level: 1, name: "Privacy" }).waitFor();
    assert.equal(await focusedText(page), "Privacy");
    const row = page.locator('[data-purpose="make_artwork"]');
    await row.locator('[data-state="given"]').waitFor();
    const receipt = row.getByRole("button", { name: "View the receipt" });
    assert.ok((await receipt.boundingBox()).height >= 44, "a text button is a 44 px target");
    assert.equal(await receipt.evaluate((n) => getComputedStyle(n).textDecorationLine), "underline");
    await row.getByRole("button", { name: "Withdraw" }).click();
    await page.locator('[data-purpose="make_artwork"] [data-state="withdrawn"]').waitFor();
    const status = page.locator("[data-account-status]");
    await status.filter({ hasText: /Consent withdrawn/ }).waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-account-status")), true);
    assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM consent_events WHERE event_type = 'withdrawn'")[0].n, 1);
    // Delete (REL-309) and export (REL-310) are both flagged off here.
    assert.equal(await page.getByText("NOT OPEN YET").count(), 2, "delete and export are flagged off");
    await page.getByRole("region", { name: "Delete account, not open yet" }).waitFor();
    await page.getByRole("region", { name: "Export, not open yet" }).waitFor();

    // Clearing asks first, says what goes, and can be left with nothing done.
    await page.evaluate(() => sessionStorage.setItem("ga.keep.x", "1"));
    const clear = page.getByRole("button", { name: "Clear this device" });
    await clear.click();
    const ask = page.getByRole("group", { name: "Clear the draft?" });
    await ask.getByText("It cannot be brought back").waitFor();
    assert.equal(await focusedText(page), "Clear the draft?");
    assert.notEqual(await ask.evaluate((n) => getComputedStyle(n).borderTopWidth), "0px", "the question has a frame");
    await ask.getByRole("button", { name: "Keep the draft" }).click();
    assert.equal(await focusedText(page), "Clear this device");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga.keep.x")), "1", "nothing cleared yet");
    await clear.click();
    await ask.getByRole("button", { name: "Clear the draft" }).click();
    await status.filter({ hasText: "This device is cleared" }).waitFor({ state: "attached" });
    await ctx.close();
  });

  test("safeReturnTo: only same-origin allow-listed paths", async () => {
    const env = envFor();
    const { ctx } = await newContext(env);
    const page = await ctx.newPage();
    for (const [rt, expectPath] of [
      ["/make/?d=1", "/make/"],
      ["//evil.example/make/", "/account/"],
      ["https://evil.example/make/", "/account/"],
      ["/\\evil.example", "/account/"],
      ["/admin/", "/account/"],
    ]) {
      await page.goto(`/account/?return_to=${encodeURIComponent(rt)}`);
      const code = await (async () => {
        await page.getByLabel("Email address").fill("ret@example.com");
        await page.getByRole("button", { name: "Send the code" }).click();
        await page.getByLabel("6-digit code").waitFor();
        return latestCode(env, "ret@example.com");
      })();
      await page.getByLabel("6-digit code").fill(code);
      // /account/ is already the address before the answer comes: wait for what
      // sign-in shows there, so a wrong redirect is seen and the sign-out below
      // cannot reach the server first.
      const verified = page.waitForResponse((r) => r.url().endsWith("/v1/auth/email/verify"));
      await page.getByRole("button", { name: "Verify" }).click();
      assert.equal((await verified).status(), 200);
      if (expectPath === "/account/") await page.locator("[data-account-signout]").waitFor();
      else await page.waitForURL((u) => u.pathname === expectPath);
      assert.equal(new URL(page.url()).pathname, expectPath, rt);
      await page.evaluate(async (api) => fetch(`${api}/v1/session/logout`, { method: "POST", credentials: "include" }), API);
      env.CONSUMER_DB.raw.prepare("DELETE FROM email_challenges").run();
      env.RATE_LIMIT.map.clear();
    }
    await ctx.close();
  });
}
