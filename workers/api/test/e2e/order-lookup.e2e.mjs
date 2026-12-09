// REL-105 (#78) browser test for /orders/lookup/. Built _site, real Worker
// with fixture order seams, mock mail and Turnstile. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadModule } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { playwright, routedContext, SITE, ORIGIN, LAYOUT_HOSTS } from "./harness.mjs";

const pw = playwright();
if (!pw) {
  test("order lookup e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "orders", "lookup", "index.html"))) {
  test("order lookup e2e", { skip: "_site/orders/lookup missing: run `bundle exec jekyll build`" }, () => {});
} else {
  const mod = await loadModule("test/helpers/orders-worker.ts", "orders-worker-e2e");
  mod.fixtures.orders.set("GA7K2QX9", { orderId: "ord_synthetic_1", emailNorm: "buyer@example.com" });
  let browser;
  before(async () => (browser = await pw.chromium.launch()));
  after(async () => browser?.close());
  const envFor = (o = {}) =>
    makeEnv({ ORDER_LOOKUP_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), ...o });
  const code = (env) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox WHERE template = 'order_lookup_code' ORDER BY rowid DESC LIMIT 1")[0].text)[1];

  test("match → code step (focused) → wrong code alert → right code → /orders/view/ with a grant; nothing in the URL", async () => {
    const env = envFor();
    mod.fixtures.grants.length = 0;
    const { ctx, stray } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    assert.equal(await page.locator('meta[name="robots"]').getAttribute("content"), "noindex, nofollow");
    await page.getByLabel("Order number").fill("ga7k-2qx9");
    await page.getByLabel("Email used for the order").fill("Buyer@Example.com");
    await page.getByRole("button", { name: "Send the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "lookup-code");
    const c = code(env);
    await page.getByLabel("6-digit code").fill(String((Number(c) + 1) % 1e6).padStart(6, "0"));
    await page.getByRole("button", { name: "Open the order" }).click();
    await page.getByRole("alert").filter({ hasText: "not right" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "alert");
    await page.getByLabel("6-digit code").fill(c);
    await Promise.all([page.waitForURL(`${ORIGIN}/orders/view/`), page.getByRole("button", { name: "Open the order" }).click()]);
    assert.equal(mod.fixtures.grants.length, 1);
    const cookie = (await ctx.cookies("https://api.generatedart.com")).find((x) => x.name === "__Host-ga_c");
    assert.ok(cookie?.httpOnly, "guest session cookie carries the grant");
    assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
    await ctx.close();
  });

  test("non-match shows the same code step; any code is refused with the same alert; flag off shows NOT OPEN YET", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    await page.getByLabel("Order number").fill("ZZ99ZZ99");
    await page.getByLabel("Email used for the order").fill("nobody@example.com");
    await page.getByRole("button", { name: "Send the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill("123456");
    await page.getByRole("button", { name: "Open the order" }).click();
    await page.getByRole("alert").filter({ hasText: "not right" }).waitFor();
    await ctx.close();

    const off = await routedContext(browser, { worker: mod.default, env: envFor({ ORDER_LOOKUP_ENABLED: undefined }) });
    const p2 = await off.ctx.newPage();
    await p2.goto("/orders/lookup/");
    await p2.getByLabel("Order number").fill("GA7K2QX9");
    await p2.getByLabel("Email used for the order").fill("buyer@example.com");
    await p2.getByRole("button", { name: "Send the code" }).click();
    await p2.getByText("NOT OPEN YET", { exact: true }).waitFor();
    await off.ctx.close();
  });
}
