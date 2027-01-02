// REL-309 (#77) delete flow on /account/privacy/, keyboard only, at 1440,
// 390 and 320 px. The page is served with the account_delete flag turned
// on (the built page has it off); the Worker has fixture participants for
// pieces and orders. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadModule } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { playwright, routedContext, SITE } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("account delete e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "privacy", "index.html"))) {
  test("account delete e2e", { skip: "_site missing: run `bundle exec jekyll build`" }, () => {});
} else {
  const mod = await loadModule("test/helpers/deletion-worker.ts", "deletion-worker-e2e");
  let browser;
  before(async () => (browser = await pw.chromium.launch()));
  after(async () => browser?.close());
  const envFor = () =>
    makeEnv({ ACCOUNT_DELETE_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });
  const flagOn = (_path, html) => html.replace('data-flag-account-delete="false"', 'data-flag-account-delete="true"');
  const lastCode = (env, email) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox WHERE to_address = ? AND template = 'sign_in_code' ORDER BY rowid DESC LIMIT 1", email)[0].text)[1];
  const press = async (page, locator, key = "Enter") => {
    await locator.focus();
    await page.keyboard.press(key);
  };
  const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");

  async function signIn(page, env, email) {
    await page.goto("/account/");
    await page.getByLabel("Email address").fill(email);
    await press(page, page.getByRole("button", { name: "Send the code" }));
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill(lastCode(env, email));
    await press(page, page.getByRole("button", { name: "Verify" }));
    await page.getByRole("heading", { level: 1, name: "Your account" }).waitFor();
  }

  for (const width of [1440, 390, 320]) {
    test(`${width}px: dialog lists what goes and stays; confirm → focus on the confirmation heading with both tails`, async () => {
      const env = envFor();
      const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      await signIn(page, env, `w${width}@example.com`);
      await page.goto("/account/privacy/");
      await press(page, page.getByRole("button", { name: "Delete my account…" }));
      await page.getByRole("heading", { name: "Delete your account?" }).waitFor();
      assert.equal(await focused(page), "Delete your account?");
      assert.equal(await page.locator("[data-variant]").getAttribute("data-variant"), "default");
      await page.getByText("Your kept pieces and their recipes").waitFor();
      const confirm = page.getByRole("button", { name: "Delete my account", exact: true });
      assert.equal(await confirm.isDisabled(), true);
      await press(page, page.getByLabel("I understand that this cannot be undone."), "Space");
      assert.equal(await confirm.evaluate((n) => getComputedStyle(n).color), "rgb(140, 29, 24)", "the error colour, once it is on");
      await press(page, confirm);
      await page.getByRole("heading", { level: 1, name: "Your account is deleted" }).waitFor();
      assert.equal(await focused(page), "Your account is deleted");
      await page.getByText(/after 30 days and server logs after 7 days/).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `no horizontal scroll at ${width}px`);
      assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM accounts")[0].n, 0);
      await ctx.close();
    });
  }

  test("stale sign-in: confirm asks for a code, then deletes without a second click", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn });
    const page = await ctx.newPage();
    await signIn(page, env, "stale@example.com");
    env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = 1").run();
    await page.goto("/account/privacy/");
    await press(page, page.getByRole("button", { name: "Delete my account…" }));
    await press(page, page.getByLabel("I understand that this cannot be undone."), "Space");
    await press(page, page.getByRole("button", { name: "Delete my account", exact: true }));
    await page.getByRole("heading", { name: /Confirm it is you/ }).waitFor();
    assert.match(await focused(page), /Confirm it is you/);
    await page.getByLabel("Email address").fill("stale@example.com");
    await press(page, page.getByRole("button", { name: "Send the code" }));
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill(lastCode(env, "stale@example.com"));
    await press(page, page.getByRole("button", { name: "Verify" }));
    await page.getByRole("heading", { level: 1, name: "Your account is deleted" }).waitFor();
    await ctx.close();
  });

  test("order in production: the liveorder variant names the order and what is kept; deletion completes as deferred", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn });
    const page = await ctx.newPage();
    await signIn(page, env, "live@example.com");
    const acct = env.CONSUMER_DB.q("SELECT account_id FROM identities WHERE subject = 'live@example.com'")[0].account_id;
    mod.fx.orders.push({ ref: "GA-SYN-7Q2K", accountId: acct, stage: "in_production", contact: "J. D." });
    await page.goto("/account/privacy/");
    await press(page, page.getByRole("button", { name: "Delete my account…" }));
    await page.locator('[data-variant="liveorder"]').waitFor();
    await page.getByText(/GA-SYN-7Q2K has gone to production or is still open.* stay until 60 days after the order is finished, then they are deleted/).waitFor();
    assert.equal(await page.locator("[data-finished-orders]").count(), 0);
    await press(page, page.getByLabel("I understand that this cannot be undone."), "Space");
    await press(page, page.getByRole("button", { name: "Delete my account", exact: true }));
    await page.getByRole("heading", { level: 1, name: "Your account is deleted" }).waitFor();
    await page.getByText(/One order is not finished yet.* are deleted 60 days after the order is finished/).waitFor();
    assert.equal(env.CONSUMER_DB.q("SELECT deletion_state s FROM accounts WHERE id = ?", acct)[0].s, "pending_orders");
    await ctx.close();
  });

  test("finished orders: the dialog and the confirmation name what stays of each and until when; one that keeps nothing is not listed", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn, viewport: { width: 320, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, env, "done@example.com");
    const accountId = env.CONSUMER_DB.q("SELECT account_id FROM identities WHERE subject = 'done@example.com'")[0].account_id;
    mod.fx.orders.push(
      { ref: "GA-SYN-DONE", accountId, stage: "terminal", keptUntil: "2999-02-01", contact: null },
      { ref: "GA-SYN-PAST", accountId, stage: "terminal", keptUntil: "2020-02-01", contact: null },
      { ref: "GA-SYN-NONE", accountId, stage: "terminal", contact: null },
    );
    await page.goto("/account/privacy/");
    await press(page, page.getByRole("button", { name: "Delete my account…" }));
    const rows = [
      "GA-SYN-DONE: its print file, delivery address and email stay until 2999-02-01, then they are deleted.",
      "GA-SYN-PAST: its print file, delivery address and email are deleted with the next daily clean-up.",
    ];
    await page.locator("[data-finished-orders]").waitFor();
    assert.deepEqual(await page.locator("[data-finished-orders] li").allTextContents(), rows);
    assert.equal(await page.locator("[data-variant]").getAttribute("data-variant"), "default", "nothing is under way");
    await press(page, page.getByLabel("I understand that this cannot be undone."), "Space");
    await press(page, page.getByRole("button", { name: "Delete my account", exact: true }));
    await page.getByRole("heading", { level: 1, name: "Your account is deleted" }).waitFor();
    assert.deepEqual(await page.locator("[data-account-root] li").allTextContents(), rows, "said again once it is done");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await ctx.close();
  });
}
