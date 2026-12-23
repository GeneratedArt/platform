// REL-310 (#94) export block on /account/privacy/, keyboard only at 390 and
// 320 px. The page is served with the account_export flag on (the built
// page has it off); fixture export sections stand in for pieces, proofs
// and orders. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadModule } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { R2Mem } from "../helpers/r2mem.mjs";
import { API, playwright, routedContext, SITE } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("account export e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "privacy", "index.html"))) {
  test("account export e2e", { skip: "_site missing: run `bundle exec jekyll build`" }, () => {});
} else {
  const mod = await loadModule("test/helpers/export-worker.ts", "export-worker-e2e");
  mod.registerFixtures();
  let browser;
  before(async () => (browser = await pw.chromium.launch()));
  after(async () => browser?.close());
  const envFor = () =>
    makeEnv({
      EXPORT_ENABLED: "1",
      TURNSTILE_MOCK: "1",
      MAIL_TRANSPORT: "mock",
      MAIL_HMAC_KEY: "m".repeat(40),
      EMAIL_CODE_KEY: "e".repeat(48),
      PIECE_KEY_V1: randomBytes(32).toString("base64"),
      CONSUMER_BUCKET: new R2Mem(),
    });
  const flagOn = (_path, html) => html.replace('data-flag-account-export="false"', 'data-flag-account-export="true"');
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

  for (const width of [390, 320]) {
    test(`${width}px keyboard only: request → status announced → download; focus stays on the export block`, async () => {
      const env = envFor();
      const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      const email = `x${width}@example.com`;
      await signIn(page, env, email);
      const acct = env.CONSUMER_DB.q("SELECT account_id FROM identities WHERE subject = ?", email)[0].account_id;
      const key = `previews/pc_${width}.png`;
      await env.CONSUMER_BUCKET.put(key, new Uint8Array([137, 80, 78, 71, 13, 10]));
      mod.fx.pieces.push({ id: `pc_${width}`, accountId: acct, style_id: "flow", engine_version: "1.0.0", captured_at: 1, kept_number: 7, points_q16: [1, 2, 3], previewKey: key });

      await page.goto("/account/privacy/");
      const request = page.getByRole("button", { name: "Request my data" });
      await request.waitFor();
      await press(page, request);
      await page.locator('[data-export-state="ready"]').waitFor();
      await page.locator("[data-account-status]").filter({ hasText: /export is (ready|being prepared)/ }).waitFor();
      assert.equal(await focused(page), "Export your data");

      const json = page.getByRole("link", { name: "Your data (JSON)" });
      const [dl] = await Promise.all([page.waitForEvent("download"), press(page, json)]);
      assert.equal(dl.suggestedFilename(), "generatedart-export.json");
      const body = JSON.parse(await (await dl.createReadStream()).toArray().then((c) => Buffer.concat(c).toString("utf8")));
      assert.deepEqual(body.pieces[0].recipe.points_q16, [1, 2, 3]);
      await page.getByRole("link", { name: "Image 1" }).waitFor();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `no horizontal scroll at ${width}px`);
      // The page URL never carries the export id.
      assert.doesNotMatch(page.url(), /exp_/);
      await ctx.close();
    });
  }

  test("a second request the same day: the block says one a day and keeps focus", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn });
    const page = await ctx.newPage();
    await signIn(page, env, "twice@example.com");
    const acct = env.CONSUMER_DB.q("SELECT account_id FROM identities WHERE subject = 'twice@example.com'")[0].account_id;
    env.CONSUMER_DB.raw.prepare("INSERT INTO data_exports (id, account_id, status, requested_at, ready_at, expires_at) VALUES ('exp_oldexpired01', ?, 'expired', ?, ?, ?)").run(acct, Math.floor(Date.now() / 1000) - 60, Math.floor(Date.now() / 1000) - 50, Math.floor(Date.now() / 1000) - 1);
    await page.goto("/account/privacy/");
    await page.locator('[data-export-state="expired"]').waitFor();
    await press(page, page.getByRole("button", { name: "Request my data" }));
    await page.getByRole("alert").filter({ hasText: "one export a day" }).waitFor();
    assert.equal(await focused(page), "Export your data");
    await ctx.close();
  });

  // `later`: what the list answers after the request, one per read; the last one repeats. null: it cannot be loaded.
  for (const [what, later, body, line] of [
    ["fails", ["building", "failed"], "The export could not be prepared.", ""],
    ["fails at once", ["failed"], "The export could not be prepared.", ""],
    ["can no longer be read", ["building", null], "Your exports could not be loaded.", ""],
    ["cannot be read at all", [null], "Your exports could not be loaded.", ""],
    ["is ready at once", ["ready"], "Ready since", "Your export is ready to download."],
  ]) {
    test(`an export that ${what}: the result line does not go on saying it is being prepared`, async () => {
      const env = envFor();
      const { ctx } = await routedContext(browser, { worker: mod.default, env, rewrite: flagOn, viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await signIn(page, env, "states@example.com");
      const answers = [[], ...later.map((status) => status && [{ id: "exp_1", status, requested_at: 1, ready_at: 1e9, expires_at: 2e9, bytes: 10, file_count: 0 }])];
      const headers = { "access-control-allow-origin": "https://generatedart.com", "access-control-allow-credentials": "true", "content-type": "application/json" };
      await ctx.route(API + "/v1/account/exports", (route) => {
        if (route.request().method() === "POST") return route.fulfill({ status: 202, headers, body: '{"id":"exp_1","status":"queued"}' });
        const exports = answers.length > 1 ? answers.shift() : answers[0];
        return exports ? route.fulfill({ status: 200, headers, body: JSON.stringify({ exports }) }) : route.fulfill({ status: 500, headers, body: "{}" });
      });
      await page.goto("/account/privacy/");
      await press(page, page.getByRole("button", { name: "Request my data" }));
      if (later[0] === "building") await page.locator("[data-account-status]").filter({ hasText: "Your export is being prepared." }).waitFor();
      await page.locator("[data-export-body]").filter({ hasText: body }).waitFor();
      await page.waitForTimeout(150);
      assert.equal(await page.textContent("[data-account-status]"), line);
      assert.equal(await focused(page), "Export your data");
      await ctx.close();
    });
  }
}
