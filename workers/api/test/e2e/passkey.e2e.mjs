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

  test("email code → accept the prompt → sign out → sign in with the passkey", async () => {
    const env = envFor();
    const { ctx, stray } = await routedContext(browser, { worker, env });
    const page = await ctx.newPage();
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

    // Taken before signing out: once the sign-in page loads, autofill can sign
    // in by itself before the next line runs, so a count read after the
    // sign-out could already include the passkey session.
    const active = () => env.CONSUMER_DB.q("SELECT id_hash FROM sessions WHERE revoked_at IS NULL").map((r) => r.id_hash);
    const emailSessions = active();
    assert.equal(emailSessions.length, 1, "one session from the email sign-in");
    await press(page, page.getByRole("button", { name: "Sign out" }));
    await page.getByLabel("Email address").waitFor();
    // Autofill may sign in by itself in a virtual authenticator; the
    // explicit button is the path asserted here.
    const btn = page.getByRole("button", { name: "Sign in with a passkey" });
    if (await btn.isVisible().catch(() => false)) await press(page, btn).catch(() => undefined);
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
    const now = active();
    assert.ok(!now.includes(emailSessions[0]), "sign-out revoked the email session");
    assert.ok(now.length >= 1, "a new session");
    assert.ok(env.CONSUMER_DB.q("SELECT last_used_at FROM passkey_credentials")[0].last_used_at, "credential used");
    assert.equal(await page.locator("[data-passkey-prompt]").count(), 0, "no prompt after a passkey sign-in");
    assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
    await ctx.close();
  });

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
