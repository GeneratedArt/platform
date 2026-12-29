// REL-109 (#47) acceptance: /account/ and /account/privacy/ as the issue
// lists them. Built pages, real Worker in-process, synthetic data only.
// Chromium by default; GA_BROWSER=webkit runs the same tests in WebKit.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorker } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { commerceDb, driveTo, seedOrder, seedProof } from "../fixtures/commerce/builders.mjs";
import { R2Mem } from "../helpers/r2mem.mjs";
import { scan } from "../leak/scan.mjs";
import { API, ORIGIN, playwright, routedContext, SITE } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("account acceptance e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "index.html"))) {
  test("account acceptance e2e", { skip: "_site/account missing: run `bundle exec jekyll build` at the repo root" }, () => {});
} else {
  const worker = await loadWorker();
  let browser;
  before(async () => (browser = await pw[process.env.GA_BROWSER || "chromium"].launch()));
  after(async () => browser?.close());

  const envFor = () =>
    makeEnv({ CONSUMER_DB: commerceDb(), CONSUMER_BUCKET: new R2Mem(), TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });
  const lastCode = (env, email) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox WHERE to_address = ? ORDER BY rowid DESC LIMIT 1", email)[0].text)[1];
  const accountOf = (env, email) => env.CONSUMER_DB.q("SELECT account_id FROM identities WHERE subject = ?", email)[0].account_id;
  const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  const homeHeading = (page) => page.getByRole("heading", { level: 1, name: "Your account" });

  /** Presses Tab until `selector` has the focus: the control is reachable without a pointer. */
  async function tabTo(page, selector) {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    }
    assert.fail(`Tab does not reach ${selector}`);
  }

  /** From the email step to a signed-in page, with the keyboard only. */
  async function signInByKeyboard(page, env, email) {
    await page.getByLabel("Email address").waitFor();
    await tabTo(page, "#ga-signin-email");
    await page.keyboard.type(email);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Enter the 6-digit code." }).waitFor();
    await tabTo(page, "#ga-signin-code");
    await page.keyboard.insertText(lastCode(env, email)); // one insert, as a paste is
    await page.keyboard.press("Enter");
  }

  async function open(env, opts = {}) {
    const r = await routedContext(browser, { worker, env, ...opts });
    r.ctx.setDefaultTimeout(10_000);
    const page = await r.ctx.newPage();
    return { ...r, page };
  }

  for (const width of [1440, 390, 320]) {
    test(`${width}px: keyboard-only sign-in ends on the home h1; no ga-auth.js, window.ethereum never read, no sideways scroll`, async () => {
      const env = envFor();
      const { ctx, page } = await open(env, { viewport: { width, height: 844 } });
      const scripts = [];
      page.on("request", (q) => scripts.push(new URL(q.url()).pathname));
      await ctx.addInitScript(() => {
        window.__ethReads = 0;
        Object.defineProperty(window, "ethereum", { configurable: true, get: () => void window.__ethReads++ });
      });
      await page.goto("/account/");
      await signInByKeyboard(page, env, "visitor@example.com");
      await homeHeading(page).waitFor();
      await page.waitForFunction(() => document.activeElement?.tagName === "H1");
      assert.equal(await focused(page), "Your account");
      assert.ok(scripts.includes("/assets/js/ga-account.js"), "the request list was recorded");
      assert.deepEqual(scripts.filter((p) => p.includes("ga-auth")), [], "no wallet bundle");
      assert.equal(await page.evaluate(() => window.__ethReads), 0, "window.ethereum is never read");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
      await ctx.close();
    });
  }

  test("a new member: the empty home has one action, 'Make a piece', to /make/", async () => {
    const env = envFor();
    const { ctx, page, calls } = await open(env);
    await page.goto("/account/");
    await signInByKeyboard(page, env, "new@example.com");
    await homeHeading(page).waitFor();
    const pieces = page.getByRole("region", { name: "Your pieces" });
    await pieces.getByText("You have not kept a piece yet.").waitFor();
    assert.equal(await pieces.getByRole("link").count(), 1);
    assert.equal(await pieces.getByRole("link", { name: "Make a piece" }).getAttribute("href"), "/make/");
    assert.ok(calls.some((c) => c.path === "/v1/pieces"));
    assert.ok(!calls.some((c) => c.path === "/v1/orders"), "orders are not read while the flag is off");
    await ctx.close();
  });

  test("home with a kept piece: the link opens that piece; a failed read is not shown as 'no pieces'", async () => {
    const env = envFor();
    const { ctx, page } = await open(env);
    await page.goto("/account/");
    await signInByKeyboard(page, env, "keeper@example.com");
    await homeHeading(page).waitFor();
    const { pieceId } = seedProof(env.CONSUMER_DB, accountOf(env, "keeper@example.com"));
    await page.reload();
    const pieces = page.getByRole("region", { name: "Your pieces" });
    const link = pieces.locator("li a");
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), `/pieces/view/?id=${pieceId}`);
    assert.doesNotMatch(await pieces.innerText(), /GA-SYN-0001/, "no kept number on the home");
    await pieces.getByText("1 piece", { exact: true }).waitFor();
    assert.equal(await pieces.getByRole("link", { name: "Open your pieces" }).getAttribute("href"), "/pieces/");
    assert.equal(await pieces.getByRole("link", { name: "Make a print" }).count(), 0, "not offered while ordering is closed");
    const privacy = page.getByRole("region", { name: "Privacy" });
    await privacy.getByText("0 consents").waitFor();
    assert.equal(await privacy.getByRole("link", { name: "Privacy and consents" }).getAttribute("href"), "/account/privacy/");
    for (const box of await page.locator(".ga-notopen").all()) assert.equal(await box.evaluate((n) => getComputedStyle(n).borderTopStyle), "dashed");

    await page.route(`${API}/v1/pieces`, (r) => r.fulfill({ status: 500, contentType: "application/json", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: '{"error":"internal"}' }));
    await page.reload();
    await pieces.getByRole("alert").filter({ hasText: "Your pieces could not be loaded." }).waitFor();
    assert.equal(await pieces.getByText("You have not kept a piece yet.").count(), 0);
    await ctx.close();
  });

  test("orders flag on: none yet, then the newest three with their status and a link to each and to the full list", async () => {
    const env = envFor();
    const flagOn = (_p, html) => html.replace('data-flag-orders="false"', 'data-flag-orders="true"');
    const { ctx, page } = await open(env, { rewrite: flagOn });
    await page.goto("/account/");
    await signInByKeyboard(page, env, "orders@example.com");
    const orders = page.getByRole("region", { name: "Orders" });
    await orders.getByText("No orders yet.").waitFor();
    const acct = accountOf(env, "orders@example.com");
    const t = Math.floor(Date.now() / 1000);
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await seedOrder(env.CONSUMER_DB, acct, { now: t - 100 + i })).orderId);
    await driveTo(env.CONSUMER_DB, ids[3], "shipped");
    await page.reload();
    await orders.locator("li").first().waitFor();
    assert.deepEqual(
      await orders.locator("li a").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      [ids[3], ids[2], ids[1]].map((id) => `/orders/view/?o=${id}`),
    );
    assert.match(await orders.locator("li").first().innerText(), /Shipped · placed \d{4}-\d{2}-\d{2}/);
    assert.equal(await orders.getByRole("link", { name: "Open your orders" }).getAttribute("href"), "/orders/");
    await ctx.close();
  });

  test("three consents: withdrawing keep_recipe sends one POST, is announced, and survives a reload; the receipt names no value or number", async () => {
    const env = envFor();
    const { ctx, page, calls } = await open(env);
    await page.goto("/account/");
    await signInByKeyboard(page, env, "consents@example.com");
    await homeHeading(page).waitFor();
    seedProof(env.CONSUMER_DB, accountOf(env, "consents@example.com")); // a kept number exists to leak
    const given = await page.evaluate(async (api) => {
      const t = await (await fetch(`${api}/v1/consents/texts?locale=en`, { credentials: "include" })).json();
      const out = [];
      for (const purpose of ["make_artwork", "keep_recipe", "print_and_send_to_printer"]) {
        const text = t.texts.find((x) => x.purpose === purpose);
        const body = JSON.stringify({ purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" });
        out.push((await fetch(`${api}/v1/consents`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body })).status);
      }
      return { statuses: out, policy: t.policy_version };
    }, API);
    assert.deepEqual(given.statuses, [201, 201, 201]);

    // The account home names each consent as it was asked, not by its code word.
    await page.reload();
    const home = page.getByRole("region", { name: "Privacy" });
    await home.getByText("3 consents").waitFor();
    assert.deepEqual((await home.locator("li > span:first-child").allInnerTexts()).sort(), ["Keep the recipe for this piece", "Make an artwork from one window", "Print and send to the print partner"]);
    assert.doesNotMatch(await home.innerText(), /_/);

    await page.goto("/account/privacy/");
    const rows = page.locator("[data-purpose]");
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(), 3);
    for (const text of await rows.allInnerTexts()) {
      assert.match(text, /given \d{4}-\d{2}-\d{2}/);
      assert.ok(text.includes(`policy ${given.policy}`));
    }

    const row = page.locator('[data-purpose="keep_recipe"]');
    const view = row.getByRole("button", { name: "View the receipt" });
    await view.focus();
    await page.keyboard.press("Enter");
    const receipt = row.locator(".ga-receipt");
    await receipt.getByText("Receipt id").waitFor();
    const terms = await receipt.locator("dl").evaluate((dl) => Object.fromEntries([...dl.querySelectorAll("dt")].map((d) => [d.textContent, d.nextElementSibling.textContent])));
    for (const k of ["Covers", "Recipients", "Stored", "Kept for", "Withdraw", "Receipt id"]) assert.ok(terms[k]?.length > 3, `the receipt states: ${k}`);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const clipped = await receipt.locator("dt").evaluateAll((dts) => dts.filter((d) => d.scrollWidth > d.clientWidth || d.clientWidth < 30).map((d) => d.textContent));
      assert.deepEqual(clipped, [], `every label is readable at ${width}px`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `no sideways scroll at ${width}px`);
      if (process.env.GA_SHOT) await receipt.screenshot({ path: `${process.env.GA_SHOT}/receipt-${width}.png` });
    }
    assert.match(terms.Recipients, /\w+: \w+/, "recipients by role");
    const pageText = await page.locator("main").innerText();
    assert.ok(!pageText.includes("GA-SYN-0001"), "no kept number");
    assert.deepEqual(scan([{ name: "privacy-page", kind: "http_out", content: pageText }]), []);

    const before = calls.length;
    await row.getByRole("button", { name: "Withdraw" }).focus();
    await page.keyboard.press("Enter");
    await row.locator('[data-state="withdrawn"]').waitFor();
    await page.locator("[data-account-status]").filter({ hasText: /^Consent withdrawn: / }).waitFor({ state: "attached" });
    assert.ok(await page.evaluate(() => document.activeElement.hasAttribute("data-account-status")), "focus is on the status");
    const posts = calls.slice(before).filter((c) => c.method === "POST");
    assert.equal(posts.length, 1);
    assert.match(posts[0].path, /^\/v1\/consents\/[^/]+\/withdraw$/);
    await page.reload();
    await row.locator('[data-state="withdrawn"]').waitFor();
    assert.equal(await page.locator('[data-purpose] [data-state="given"]').count(), 2, "the other two are untouched");
    await ctx.close();
  });

  test("signed out on /account/privacy/: only the session is read; signing in stays on the page", async () => {
    const env = envFor();
    const { ctx, page, calls } = await open(env);
    await page.goto("/account/privacy/");
    await page.getByLabel("Email address").waitFor();
    await page.waitForLoadState("networkidle");
    assert.deepEqual([...new Set(calls.filter((c) => c.method === "GET").map((c) => c.path))], ["/v1/session"]);
    // The one other call asks whether passkey sign-in is open; it carries no visitor data.
    assert.deepEqual(calls.filter((c) => c.method !== "GET" && !(c.path === "/v1/auth/passkey/login/options" && !c.body)), []);
    await signInByKeyboard(page, env, "back@example.com");
    await page.getByRole("heading", { level: 1, name: "Privacy" }).waitFor();
    assert.equal(page.url(), `${ORIGIN}/account/privacy/`);
    await ctx.close();
  });

  for (const from of ["/orders/", "/pieces/"]) {
    test(`the sign-in link on ${from} brings the buyer back to ${from}`, async () => {
      const env = envFor();
      const { ctx, page } = await open(env);
      await page.goto(from);
      await page.locator('main a[href^="/account/?"]:visible').first().click();
      await signInByKeyboard(page, env, "return@example.com");
      await page.waitForURL(`${ORIGIN}${from}`);
      await ctx.close();
    });
  }

  test("the `next` parameter follows the same allow-list as `return_to`", async () => {
    const env = envFor();
    const { ctx, page } = await open(env);
    await page.goto(`/account/?next=${encodeURIComponent("https://example.org/pieces/")}`);
    await signInByKeyboard(page, env, "next@example.com");
    await homeHeading(page).waitFor();
    assert.equal(new URL(page.url()).origin + new URL(page.url()).pathname, `${ORIGIN}/account/`);
    await ctx.close();
  });

  test("built pages: noindex on both; /privacy/ links to the privacy controls and has no mailto:", () => {
    for (const p of ["account", "account/privacy"]) assert.match(readFileSync(join(SITE, p, "index.html"), "utf8"), /<meta name="robots" content="noindex/);
    const html = readFileSync(join(SITE, "privacy", "index.html"), "utf8");
    assert.ok(!html.includes("mailto:"));
    assert.ok(html.includes('href="/account/privacy/"'));
  });
}
