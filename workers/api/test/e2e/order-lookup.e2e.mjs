// REL-105 (#78) browser test for /orders/lookup/. Built _site, real Worker
// with fixture order seams, mock mail and Turnstile. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadModule } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { loadCommerceWorker, paidOrder } from "../fixtures/commerce/builders.mjs";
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

  test("a real order: the right code opens it, the address stays bare, a reload keeps it; with storage blocked the page says what to do", async () => {
    const W = await loadCommerceWorker();
    W.resetFakePayments(new W.FakePayments());
    W.resetMockSupplier(new W.MockSupplier());
    const t = await paidOrder({ env: { ORDER_LOOKUP_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test" } });
    const number = t.db.q("SELECT public_number n FROM orders WHERE id = ?", t.orderId)[0].n;
    const enter = async (page) => {
      await page.goto("/orders/lookup/");
      await page.getByLabel("Order number").fill(number);
      await page.getByLabel("Email used for the order").fill(t.email);
      await page.getByRole("button", { name: "Send the code" }).click();
      await page.getByLabel("6-digit code").waitFor(); // the mail has gone
      await page.getByLabel("6-digit code").fill(code(t.env));
      await page.getByRole("button", { name: "Open the order" }).click();
    };
    const { ctx, calls } = await routedContext(browser, { worker: W.default, env: t.env });
    const page = await ctx.newPage();
    const urls = [];
    page.on("framenavigated", (f) => urls.push(f.url()));
    await enter(page);
    await page.getByRole("heading", { level: 1, name: `Order ${number}` }).waitFor();
    await page.reload();
    await page.getByRole("heading", { level: 1, name: `Order ${number}` }).waitFor();
    assert.deepEqual([...new Set(urls)], [`${ORIGIN}/orders/lookup/`, `${ORIGIN}/orders/view/`]);
    assert.doesNotMatch(await page.innerText("main"), /Musterstra/, "a visitor never sees the street");
    assert.ok(calls.some((c) => c.path === `/v1/orders/${t.orderId}`));
    await ctx.close();

    const shut = await routedContext(browser, { worker: W.default, env: t.env });
    await shut.ctx.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("blocked", "SecurityError"); } }));
    const p2 = await shut.ctx.newPage();
    await enter(p2);
    await p2.getByRole("alert").filter({ hasText: "The code was right, but this browser does not let the site open the order." }).waitFor();
    assert.equal(p2.url(), `${ORIGIN}/orders/lookup/`);
    await shut.ctx.close();
  });

  for (const width of [1440, 390, 320]) {
    test(`${width}px, keyboard only: lookup → pasted "123 456" style code → order page; the step is announced; the address bar never carries a value`, async () => {
      const env = envFor();
      mod.fixtures.grants.length = 0;
      const { ctx, calls } = await routedContext(browser, { worker: mod.default, env, viewport: { width, height: 800 } });
      const page = await ctx.newPage();
      const urls = [];
      page.on("framenavigated", (f) => urls.push(f.url()));
      const id = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
      const tabTo = async (want) => {
        for (let i = 0; i < 60; i++) { if ((await id()) === want) return; await page.keyboard.press("Tab"); }
        assert.fail(`${want} not reachable with Tab`);
      };
      await page.goto("/orders/lookup/");
      await tabTo("lookup-number");
      await page.keyboard.type("GA7K-2QX9");
      await tabTo("lookup-email");
      await page.keyboard.type("buyer@example.com");
      await page.keyboard.press("Enter");
      await page.getByLabel("6-digit code").waitFor();
      await page.waitForFunction(() => /enter the 6-digit code/.test(document.querySelector("[data-lookup-status]")?.textContent ?? ""));
      assert.equal(await id(), "lookup-code", "typing can start at once");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const c = code(env);
      const spaced = `${c.slice(0, 3)} ${c.slice(3)}`;
      await page.keyboard.insertText(spaced); // what a paste does
      assert.equal(await page.getByLabel("6-digit code").inputValue(), spaced, "not cut");
      await Promise.all([page.waitForURL(`${ORIGIN}/orders/view/`), page.keyboard.press("Enter")]);
      assert.equal(mod.fixtures.grants.length, 1);
      assert.deepEqual([...new Set(urls)], [`${ORIGIN}/orders/lookup/`, `${ORIGIN}/orders/view/`]);
      const lookupId = JSON.parse(calls.find((x) => x.path === "/v1/orders/lookup/verify").body).lookup_id;
      for (const v of [c, "GA7K", "buyer", lookupId]) assert.ok(!calls.some((x) => x.path.includes(v)), "no value in an API path");
      await ctx.close();
    });
  }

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
