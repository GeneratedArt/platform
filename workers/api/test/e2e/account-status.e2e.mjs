// What the account pages say, and whether it can be seen: email sign-in on a
// build without a bot-check key, and the result line of /account/,
// /account/privacy/ and /account/connections/ at 1440, 390 and 320 px.
// Built _site, real Worker in-process, mock mail. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadWorker, caller } from "../helpers/app.mjs";
import { makeEnv, seedAccount, seedMember, seedSession } from "../helpers/env.mjs";
import { API, SITE, playwright, routedContext } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("account status e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "index.html"))) {
  test("account status e2e", { skip: "_site missing: run `bundle exec jekyll build`" }, () => {});
} else {
  const worker = await loadWorker();
  let browser;
  before(async () => (browser = await pw[process.env.GA_BROWSER === "webkit" ? "webkit" : "chromium"].launch()));
  after(async () => browser?.close());
  const envFor = (o = {}) => makeEnv({ TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), ...o });
  const lastCode = (env, email) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox WHERE to_address = ? ORDER BY rowid DESC LIMIT 1", email)[0].text)[1];

  /** A page with a session of `account` (none when null). `key`: the build has a bot check. */
  async function openAs(env, account, path, { key = false, width = 1440, height = 844 } = {}) {
    const { ctx, calls } = await routedContext(browser, { worker, env, turnstileMock: key, viewport: { width, height } });
    let cookie = null;
    if (account) {
      const s = seedSession(env.CONSUMER_DB, account);
      cookie = s.cookie;
      await ctx.addCookies([{ name: "__Host-ga_c", value: s.token, url: API, secure: true, httpOnly: true, sameSite: "Lax" }]);
    }
    const page = await ctx.newPage();
    await page.goto(path);
    return { ctx, page, calls, cookie };
  }
  async function giveConsent(env, cookie, purpose = "make_artwork") {
    const call = caller(worker, env);
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.equal(r.status, 201);
  }
  /** Fail the next `method path` once, before the Worker sees it. */
  const failOnce = (ctx, method, path) =>
    ctx.route(API + path, (route) => (route.request().method() === method ? route.fulfill({ status: 503, headers: { "access-control-allow-origin": "https://generatedart.com", "access-control-allow-credentials": "true", "content-type": "application/json" }, body: '{"error":"unavailable"}' }) : route.fallback()), { times: 2 });

  /** The line is on screen: inside the viewport, wide enough to read, and nothing (the sticky header above all) covers it. */
  async function assertSeen(page, sel, text) {
    await page.locator(sel).filter({ hasText: text }).waitFor({ state: "attached" });
    await page.waitForTimeout(100);
    const v = await page.evaluate((sel) => {
      const el = document.querySelector(sel), b = el.getBoundingClientRect(), at = (y) => el.contains(document.elementFromPoint(b.left + b.width / 2, y));
      return { top: b.top, bottom: b.bottom, width: b.width, vh: innerHeight, clear: at(b.top + 3) && at(b.bottom - 3), side: document.documentElement.scrollWidth > innerWidth, role: el.getAttribute("role") };
    }, sel);
    assert.ok(v.width > 200, `readable width, got ${v.width}`);
    assert.ok(v.top >= 0 && v.bottom <= v.vh, `inside the viewport: ${v.top}..${v.bottom} of ${v.vh}`);
    assert.ok(v.clear, "not covered");
    assert.equal(v.side, false, "no sideways scroll");
    assert.equal(v.role, "status");
  }
  /** Empty: nothing to see, but still in the accessibility tree, so the first message is announced. */
  async function assertQuiet(page, sel) {
    const v = await page.evaluate((sel) => {
      const el = document.querySelector(sel), b = el.getBoundingClientRect(), c = getComputedStyle(el);
      return { text: el.textContent, w: b.width, h: b.height, display: c.display, visibility: c.visibility, border: c.borderTopWidth };
    }, sel);
    assert.deepEqual(v, { text: "", w: 1, h: 1, display: "block", visibility: "visible", border: "0px" });
  }
  const STATUS = "[data-account-status]";

  test("no bot check on this build and no session: email sign-in is not available yet, never 'try again'; a passkey still signs in", async () => {
    const env = envFor({ PASSKEYS_ENABLED: "1", WEBAUTHN_RP_ID: "generatedart.com", WEBAUTHN_ORIGINS: "https://generatedart.com" });
    const { ctx, page, calls } = await openAs(env, null, "/account/");
    await page.getByText("Email sign-in is not available yet.").waitFor();
    assert.equal(await page.getByLabel("Email address").isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Send the code" }).isDisabled(), true);
    assert.doesNotMatch(await page.textContent("main"), /[Tt]ry again|We send a 6-digit code/);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Sign in with your email.");
    const passkey = page.getByRole("button", { name: "Sign in with a passkey" });
    await passkey.waitFor();
    assert.equal(await passkey.isDisabled(), false);
    assert.ok(!calls.some((c) => c.path === "/v1/auth/email/start"));
    await ctx.close();
  });

  test("a passkey that fails where there is no email sign-in: try again, not 'use the email code'", async () => {
    const env = envFor({ PASSKEYS_ENABLED: "1", WEBAUTHN_RP_ID: "generatedart.com", WEBAUTHN_ORIGINS: "https://generatedart.com" });
    for (const key of [false, true]) {
      const { ctx, page } = await openAs(env, null, "/account/", { key });
      await page.evaluate(() => { navigator.credentials.get = () => Promise.reject(new DOMException("cancelled", "NotAllowedError")); });
      await page.getByRole("button", { name: "Sign in with a passkey" }).click();
      await assertSeen(page, STATUS, "That passkey did not work.");
      assert.equal(await page.textContent(STATUS), `That passkey did not work. ${key ? "Use the email code instead." : "Try again."}`);
      await ctx.close();
    }
  });

  test("no bot check on this build and the session cannot be read: that is said, not 'not available yet'; one failed read is asked again", async () => {
    const env = envFor();
    const acct = seedMember(env.CONSUMER_DB, "member@example.com");
    for (const path of ["/account/", "/account/privacy/"]) {
      const { ctx, page } = await openAs(env, acct, "/404.html");
      let fails = Infinity;
      await ctx.route(API + "/v1/session", (route) => (fails-- > 0 ? route.fulfill({ status: 500, headers: { "access-control-allow-origin": "https://generatedart.com", "access-control-allow-credentials": "true", "content-type": "application/json" }, body: "{}" }) : route.fallback()));
      await page.goto(path);
      await page.getByRole("alert").filter({ hasText: "Your account could not be loaded. Nothing was changed. Reload the page to try again." }).waitFor();
      assert.doesNotMatch(await page.textContent("main"), /not available yet/);
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "H1");
      fails = 1;
      await page.reload();
      await page.getByText("Signed in as member@example.com").waitFor();
      await ctx.close();
    }
  });

  test("no bot check on this build, but a guest session: the code is sent and signs in, as before", async () => {
    const env = envFor();
    const { ctx, page } = await openAs(env, seedAccount(env.CONSUMER_DB), "/account/");
    await page.getByLabel("Email address").fill("guest@example.com");
    await page.getByRole("button", { name: "Send the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill(lastCode(env, "guest@example.com"));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.getByText("Signed in as guest@example.com").waitFor();
    await ctx.close();
  });

  test("the server cannot send codes (503): the form says email sign-in is not available yet", async () => {
    const env = envFor({ CONSUMER_EMAIL_SIGNIN: "0" });
    const { ctx, page } = await openAs(env, null, "/account/", { key: true });
    await page.getByLabel("Email address").fill("visitor@example.com");
    await page.getByRole("button", { name: "Send the code" }).click();
    assert.equal(await page.locator("#ga-signin-email-err").textContent(), "Email sign-in is not available yet.");
    await ctx.close();
  });

  // Phones held sideways, and a desktop zoomed in.
  for (const [width, height] of [[844, 390], [667, 320], [640, 360], [320, 256]]) {
    test(`${width}x${height} /account/privacy/: a result comes into view, and no control reached with the keyboard or clicked is behind the header or the line`, async () => {
      const env = envFor();
      const { ctx, page, cookie } = await openAs(env, seedMember(env.CONSUMER_DB, "member@example.com"), "/account/", { width, height });
      await giveConsent(env, cookie);
      await giveConsent(env, cookie, "keep_recipe");
      await page.goto("/account/privacy/");
      const withdraw = page.getByRole("button", { name: "Withdraw", exact: true });
      await withdraw.first().waitFor();
      const inView = async (text) => {
        await page.locator(STATUS).filter({ hasText: text }).waitFor({ state: "attached" });
        await page.waitForTimeout(150);
        const v = await page.evaluate((sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; }, STATUS);
        assert.ok(v.top < height - 40 && v.bottom > 61 + 40, `in view: ${v.top}..${v.bottom} of ${height}`);
      };
      for (const act of ["Clear this device", "Withdraw", "Withdraw"]) {
        await page.getByRole("button", { name: act, exact: true }).first().click({ timeout: 5000 });
        if (act === "Clear this device") await page.getByRole("button", { name: "Clear the draft" }).click({ timeout: 5000 });
        await inView(act === "Withdraw" ? "Consent withdrawn" : "This device is cleared.");
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press("Shift+Tab");
          const bad = await page.evaluate(() => {
            const a = document.activeElement, b = a.getBoundingClientRect();
            if (!a.closest("main")) return null;
            const seen = [b.top + 2, b.bottom - 2].every((y) => a.contains(document.elementFromPoint(b.left + b.width / 2, y)));
            return seen ? null : `${a.textContent} ${b.top}..${b.bottom}`;
          });
          assert.equal(bad, null, `after ${act}`);
        }
      }
      // Focus goes to the heading here, not to the line: the line still comes into view.
      await page.goto("/account/");
      await page.locator("[data-account-signout]").click();
      await inView("Signed out.");
      await ctx.close();
    });
  }

  for (const width of [1440, 390, 320]) {
    test(`${width}px /account/privacy/: a cleared device, a failed and a done withdrawal and a failed sign-out are all visible; an old result goes when a new action starts`, async () => {
      const env = envFor();
      const acct = seedMember(env.CONSUMER_DB, "member@example.com");
      const { ctx, page, cookie } = await openAs(env, acct, "/account/", { width });
      await giveConsent(env, cookie);
      await page.goto("/account/privacy/");
      await page.getByRole("button", { name: "Withdraw" }).waitFor();
      await assertQuiet(page, STATUS);

      await page.getByRole("button", { name: "Clear this device" }).click();
      await page.getByRole("button", { name: "Clear the draft" }).click();
      await assertSeen(page, STATUS, "This device is cleared.");
      assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-account-status")), true);

      // Going back with the keyboard: no control hides under the line.
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Shift+Tab");
        const hidden = await page.evaluate((sel) => {
          const f = document.activeElement.getBoundingClientRect(), l = document.querySelector(sel).getBoundingClientRect();
          return document.activeElement.closest("main") && f.bottom > l.top && f.top < l.bottom ? document.activeElement.textContent : null;
        }, STATUS);
        assert.equal(hidden, null, "the focused control is clear of the line");
      }

      await page.getByRole("button", { name: "View the receipt" }).click();
      assert.equal(await page.textContent(STATUS), "", "the old result does not stay under a new action");

      await failOnce(ctx, "POST", "/v1/consents/*/withdraw");
      await page.getByRole("button", { name: "Withdraw" }).click();
      await assertSeen(page, STATUS, "The consent could not be withdrawn. Try again.");
      await ctx.unroute(API + "/v1/consents/*/withdraw");
      await page.getByRole("button", { name: "Withdraw" }).click();
      await assertSeen(page, STATUS, "Consent withdrawn: Make an artwork from one window. The draft on our side was deleted;");

      await failOnce(ctx, "POST", "/v1/session/logout");
      await page.getByRole("button", { name: "Sign out" }).click();
      await assertSeen(page, STATUS, "You are still signed in. Try again.");
      await ctx.close();
    });

    test(`${width}px /account/: "Signed out." is visible although focus is on the sign-in heading`, async () => {
      const env = envFor();
      const { ctx, page } = await openAs(env, seedMember(env.CONSUMER_DB, "member@example.com"), "/account/", { width });
      await page.locator("[data-account-signout]").click();
      await assertSeen(page, STATUS, "Signed out.");
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Sign in with your email.");
      await ctx.close();
    });

    test(`${width}px /account/connections/: the result is visible, and focus stays on the heading`, async () => {
      const env = envFor({ CONNECT_STATE_KEY: Buffer.alloc(32, 7).toString("base64"), CONNECT_MOCK: "1", CONNECT_RETURN_ORIGIN: "https://generatedart.com", CONNECT_CALLBACK_BASE: API });
      const { ctx, page } = await openAs(env, seedMember(env.CONSUMER_DB, "member@example.com"), "/account/connections/?connect=denied", { width });
      await assertSeen(page, "[data-connections-status]", "You did not allow access. Nothing was read.");
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "H1");
      await page.goto("/account/connections/");
      await page.locator("[data-connections]").waitFor();
      await assertQuiet(page, "[data-connections-status]");
      await ctx.close();
    });
  }
}
