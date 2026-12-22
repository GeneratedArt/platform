// REL-104 (#88) passkeys in Chromium with a CDP virtual authenticator.
// Built _site, real Worker with PASSKEYS_ENABLED, mock mail and Turnstile.
// Synthetic account visitor@example.com only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadWorker } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { playwright, routedContext, SITE, LAYOUT_HOSTS } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("passkey e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "index.html"))) {
  test("passkey e2e", { skip: "_site missing: run `bundle exec jekyll build`" }, () => {});
} else {
  const worker = await loadWorker();
  let browser;
  before(async () => (browser = await pw.chromium.launch()));
  after(async () => browser?.close());
  const envFor = () =>
    makeEnv({
      PASSKEYS_ENABLED: "1",
      WEBAUTHN_RP_ID: "generatedart.com",
      WEBAUTHN_ORIGINS: "https://generatedart.com",
      TURNSTILE_MOCK: "1",
      MAIL_TRANSPORT: "mock",
      MAIL_HMAC_KEY: "m".repeat(40),
      EMAIL_CODE_KEY: "e".repeat(48),
    });
  const lastCode = (env, email) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox WHERE to_address = ? ORDER BY rowid DESC LIMIT 1", email)[0].text)[1];
  const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  const press = async (page, locator, key = "Enter") => {
    await locator.focus();
    await page.keyboard.press(key);
  };

  async function withAuthenticator(page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    return { cdp, authenticatorId };
  }
  async function emailSignIn(page, env, email) {
    await page.goto("/account/");
    await page.getByLabel("Email address").fill(email);
    await press(page, page.getByRole("button", { name: "Send the code" }));
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill(lastCode(env, email));
    await press(page, page.getByRole("button", { name: "Verify" }));
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
  }

  // Two ways back in after sign-out, each the only ceremony in its run (#88):
  //  - "button": the page is told conditional mediation is unavailable, so
  //    autofill is never armed and only the explicit button can sign in;
  //  - "autofill": nothing is pressed; the virtual authenticator answers the
  //    conditional request on the email field.
  // Racing the two (press the button if it is still visible) let both
  // ceremonies finish under load and issued two sessions.
  for (const path of ["button", "autofill"]) {
    test(`email code → accept the prompt → sign out → sign in with the passkey (${path})`, async () => {
      const env = envFor();
      const { ctx, stray } = await routedContext(browser, { worker, env });
      const page = await ctx.newPage();
      if (path === "button") {
        await page.addInitScript(() => {
          if (window.PublicKeyCredential) PublicKeyCredential.isConditionalMediationAvailable = async () => false;
        });
      }
      let verifies = 0;
      page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/v1/auth/passkey/login/verify") verifies += 1; });
      const { cdp, authenticatorId } = await withAuthenticator(page);
      await emailSignIn(page, env, "visitor@example.com");
      await page.locator("[data-passkey-prompt]").waitFor();
      await press(page, page.getByRole("button", { name: "Add a passkey" }).first());
      await page.locator("[data-passkey-prompt]").waitFor({ state: "detached" });
      await page.locator("[data-passkeys] li").waitFor();
      const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
      assert.equal(credentials.length, 1);
      assert.equal(credentials[0].isResidentCredential, true);
      assert.equal(env.CONSUMER_DB.count("passkey_credentials"), 1);
      assert.equal(verifies, 0, "no passkey sign-in before sign-out");

      // Baseline before signing out: every session row that exists now. The
      // autofill sign-in can finish as soon as the form appears, so a count
      // read after "Sign out" may already include the new session.
      const prior = new Set(env.CONSUMER_DB.q("SELECT id_hash FROM sessions").map((r) => r.id_hash));
      const signedOutAt = Math.floor(Date.now() / 1000);
      // The heading is on the page before sign-out too: wait for the verify
      // answer, not only the heading. Registered before the click, so an
      // autofill that finishes at once is not missed.
      const verified = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/v1/auth/passkey/login/verify");
      await press(page, page.getByRole("button", { name: "Sign out" }));
      if (path === "button") {
        await page.getByLabel("Email address").waitFor();
        await press(page, page.getByRole("button", { name: "Sign in with a passkey" }));
      }
      assert.equal((await verified).status(), 200, "the passkey sign-in was accepted");
      await page.locator("[data-passkeys] li").waitFor();
      await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
      const rows = env.CONSUMER_DB.q("SELECT id_hash, revoked_at FROM sessions");
      assert.ok(rows.some((r) => prior.has(r.id_hash)), "the baseline held the email session");
      assert.ok(rows.filter((r) => prior.has(r.id_hash)).every((r) => r.revoked_at !== null), "the email session was revoked by sign-out");
      assert.equal(rows.filter((r) => !prior.has(r.id_hash) && r.revoked_at === null).length, 1, "exactly one new session");
      assert.equal(verifies, 1, "exactly one passkey ceremony was verified");
      const used = env.CONSUMER_DB.q("SELECT last_used_at FROM passkey_credentials")[0].last_used_at;
      assert.ok(used && used >= signedOutAt, "the new session came from the passkey, used after sign-out");
      assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address = 'visitor@example.com'")[0].n, 1, "no second email code: not an email sign-in");
      assert.equal(await page.locator("[data-passkey-prompt]").count(), 0, "no prompt after a passkey sign-in");
      assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
      await ctx.close();
    });
  }

  for (const width of [390, 320]) {
    test(`${width}px keyboard only: 'Not now' returns focus to the account heading; the prompt stays away; email sign-in still works`, async () => {
      const env = envFor();
      const { ctx } = await routedContext(browser, { worker, env, viewport: { width, height: 800 } });
      const page = await ctx.newPage();
      await withAuthenticator(page);
      await emailSignIn(page, env, `narrow${width}@example.com`);
      await page.locator("[data-passkey-prompt]").waitFor();
      await press(page, page.getByRole("button", { name: "Not now" }));
      await page.locator("[data-passkey-prompt]").waitFor({ state: "detached" });
      assert.equal(await focused(page), "Your account");
      await press(page, page.getByRole("button", { name: "Sign out" }));
      await emailSignIn(page, env, `narrow${width}@example.com`);
      assert.equal(await page.locator("[data-passkey-prompt]").count(), 0, "not shown again this session");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
      assert.equal(env.CONSUMER_DB.count("passkey_credentials"), 0);
      await ctx.close();
    });
  }
}
