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

  test("match → check your email → code step (focused) → wrong code → right code → /orders/view/ with a grant; nothing in the URL", async () => {
    const env = envFor();
    mod.fixtures.grants.length = 0;
    const { ctx, stray } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    assert.equal(await page.locator('meta[name="robots"]').getAttribute("content"), "noindex, nofollow");
    await page.getByLabel("Order number").fill("ga7k-2qx9");
    await page.getByLabel("Email address").fill("Buyer@Example.com");
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("button", { name: "Enter the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "lookup-code");
    const c = code(env);
    await page.getByLabel("6-digit code").fill(String((Number(c) + 1) % 1e6).padStart(6, "0"));
    await page.getByRole("button", { name: "Open my order" }).click();
    await page.locator("#lookup-code-error").filter({ hasText: "not right" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "lookup-code", "ready for another try");
    assert.equal(await page.getAttribute("#lookup-code", "aria-describedby"), "lookup-code-error lookup-code-help");
    await page.getByLabel("6-digit code").fill(c);
    await Promise.all([page.waitForURL(`${ORIGIN}/orders/view/`), page.getByRole("button", { name: "Open my order" }).click()]);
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
      await page.getByLabel("Email address").fill(t.email);
      await page.getByRole("button", { name: "Send me a code" }).click();
      await page.getByRole("button", { name: "Enter the code" }).click(); // the mail has gone
      await page.getByLabel("6-digit code").fill(code(t.env));
      await page.getByRole("button", { name: "Open my order" }).click();
    };
    const { ctx, calls } = await routedContext(browser, { worker: W.default, env: t.env });
    const page = await ctx.newPage();
    const urls = [];
    page.on("framenavigated", (f) => urls.push(f.url()));
    await enter(page);
    await page.getByRole("heading", { level: 1, name: "Paid. Production starts shortly." }).waitFor();
    assert.equal(await page.textContent("#ga-ord-number"), number);
    await page.reload();
    await page.getByRole("heading", { level: 1, name: "Paid. Production starts shortly." }).waitFor();
    assert.equal(await page.textContent("#ga-ord-number"), number);
    assert.deepEqual([...new Set(urls)], [`${ORIGIN}/orders/lookup/`, `${ORIGIN}/orders/view/`]);
    assert.doesNotMatch(await page.innerText("main"), /Musterstra|Käufer|10115/, "a visitor never sees the street, the full name or the postal code");
    await page.locator("#ga-ord-rc-to dd").waitFor(); // read after the order is shown
    assert.match(await page.innerText("#ga-ord-rc-to"), /T\. K\., 10••• Berlin, Germany/);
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
      await page.waitForFunction(() => /check your email/.test(document.querySelector("[data-lookup-status]")?.textContent ?? ""));
      assert.equal(await id(), "Check your email.");
      await tabTo("Enter the code");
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

  test("a wrong format: the error is at its field, what was typed stays, nothing is asked of the server; the same for the code", async () => {
    const { ctx, calls } = await routedContext(browser, { worker: mod.default, env: envFor(), viewport: { width: 320, height: 640 } });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    const number = page.getByLabel("Order number"), email = page.getByLabel("Email address"), send = page.getByRole("button", { name: "Send me a code" });
    const id = () => page.evaluate(() => document.activeElement?.id);
    await number.fill("GA!"); await email.fill("buyer@example.com"); await send.click();
    assert.match(await page.textContent("#lookup-number-error"), /^Check the order number/);
    assert.deepEqual([await id(), await number.inputValue(), await email.inputValue()], ["lookup-number", "GA!", "buyer@example.com"]);
    assert.deepEqual([await number.getAttribute("aria-invalid"), await number.getAttribute("aria-describedby"), await email.getAttribute("aria-invalid")], ["true", "lookup-number-error lookup-number-help", null]);
    await number.fill("GA-7K2QX9"); await email.fill("buyer"); await send.click();
    assert.deepEqual([await id(), await page.isVisible("#lookup-number-error"), await page.isVisible("#lookup-email-error")], ["lookup-email", false, true]);
    assert.equal(calls.filter((c) => c.path.startsWith("/v1/orders")).length, 0);
    await email.fill("buyer@example.com"); await send.click();
    await page.getByRole("button", { name: "Enter the code" }).click();
    await page.getByLabel("6-digit code").fill("12");
    await page.getByRole("button", { name: "Open my order" }).click();
    assert.equal(await page.textContent("#lookup-code-error"), "Enter the 6 digits from the email.");
    assert.equal(calls.filter((c) => c.path.endsWith("/verify")).length, 0, "no try is spent");
    await ctx.close();
  });

  test("Check your email: the details entered, help and the real limits; Send again says no more than that; past the hourly limit an earlier code still opens the order", async () => {
    const env = envFor();
    mod.fixtures.grants.length = 0;
    const { ctx } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    const sent = () => env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox")[0].n;
    const seen = [];
    for (const [n, e] of [["GA7K2QX9", "buyer@example.com"], ["ZZ99ZZ99", "nobody@example.com"]]) {
      await page.goto("/orders/lookup/");
      await page.getByLabel("Order number").fill(n);
      await page.getByLabel("Email address").fill(e);
      await page.getByRole("button", { name: "Send me a code" }).click();
      await page.getByRole("heading", { level: 1, name: "Check your email." }).waitFor();
      assert.deepEqual(await page.locator("[data-order-lookup] dd").allTextContents(), [n, e]);
      seen.push((await page.innerText("[data-order-lookup]")).replace(n, "N").replace(e, "E"));
    }
    assert.equal(seen[0], seen[1], "one page for a match and a non-match");
    assert.match(seen[0], /At most 3 codes an hour go out for one order or one email address\./);
    assert.doesNotMatch(seen[0], /once a minute|has been sent|We sent/);

    await page.goto("/orders/lookup/");
    await page.getByLabel("Order number").fill("GA7K2QX9");
    await page.getByLabel("Email address").fill("buyer@example.com");
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("button", { name: "Send again" }).waitFor();
    env.CONSUMER_DB.raw.prepare("INSERT INTO order_lookups (id_hash, order_id, email_hmac, code_hmac, created_at, expires_at, ip_trunc) SELECT id_hash || value, order_id, email_hmac, NULL, created_at, expires_at, ip_trunc FROM order_lookups, json_each('[1,2]') WHERE order_id IS NOT NULL").run();
    const c = code(env), before = sent();
    await page.getByRole("button", { name: "Send again" }).click();
    await page.getByRole("status").filter({ hasText: "If the details match, a new code is on its way." }).waitFor();
    assert.equal(sent(), before, "over the limit: no mail, the same answer");
    await page.getByRole("button", { name: "Enter the code" }).click();
    await page.getByLabel("6-digit code").fill(c);
    await Promise.all([page.waitForURL(`${ORIGIN}/orders/view/`), page.getByRole("button", { name: "Open my order" }).click()]);
    assert.equal(mod.fixtures.grants.length, 1);
    await ctx.close();
  });

  test("while a code is asked for, no other button works; afterwards the pressed one has the focus again", async () => {
    const { ctx } = await routedContext(browser, { worker: mod.default, env: envFor() });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    await page.getByLabel("Order number").fill("GA7K2QX9");
    await page.getByLabel("Email address").fill("buyer@example.com");
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("button", { name: "Send again" }).waitFor();
    let go;
    await ctx.route("**/v1/orders/lookup", async (r) => { if (r.request().method() === "POST") await new Promise((f) => (go = f)); await r.fallback(); });
    const waiting = async () => { while (!go) await page.waitForTimeout(20); const f = go; go = null; return f; };
    const usable = () => page.locator("[data-order-lookup] button:enabled").allTextContents();
    await page.getByRole("button", { name: "Send again" }).focus();
    await page.keyboard.press("Enter");
    let answer = await waiting();
    assert.deepEqual(await usable(), []);
    answer();
    await page.getByRole("status").filter({ hasText: "a new code is on its way" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === "Send again");
    assert.deepEqual(await usable(), ["Enter the code", "Send again", "Change these details"]);
    await page.getByRole("button", { name: "Enter the code" }).click();
    await page.getByRole("button", { name: "Send a new code" }).click();
    answer = await waiting();
    assert.deepEqual(await usable(), [], "the details cannot be changed under an answer that is still to come");
    answer();
    await page.getByRole("heading", { level: 1, name: "Check your email." }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Check your email.");
    await ctx.close();
  });

  test("five wrong codes, a throttled network and a lost connection: each says what to do, and what was entered stays", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    await page.getByLabel("Order number").fill("GA7K2QX9");
    await page.getByLabel("Email address").fill("buyer@example.com");
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("button", { name: "Enter the code" }).click();
    const bad = String((Number(code(env)) + 1) % 1e6).padStart(6, "0");
    for (let i = 0; i < 5; i++) {
      await page.getByLabel("6-digit code").fill(bad);
      const done = page.waitForResponse((r) => r.url().endsWith("/verify") && r.request().method() === "POST");
      await page.getByRole("button", { name: "Open my order" }).click();
      await done;
      await page.waitForFunction(() => !document.querySelector("[data-order-lookup] form button").disabled);
    }
    await page.getByRole("alert").filter({ hasText: "This code no longer works after 5 tries." }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "alert");
    assert.deepEqual(await page.locator("[data-order-lookup] .ga-btn--accent:visible").allTextContents(), ["Send a new code"]);
    let answer = (r) => r.fulfill({ status: 429, contentType: "application/json", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: '{"error":"rate_limited"}' });
    await ctx.route("**/v1/orders/lookup", (r) => (r.request().method() === "OPTIONS" ? r.fallback() : answer(r)));
    await page.getByRole("button", { name: "Send a new code" }).click();
    await page.getByRole("alert").filter({ hasText: "Too many lookups from this network. Wait 10 minutes and try again." }).waitFor();
    await page.getByRole("button", { name: "Use different details" }).click();
    assert.deepEqual([await page.getByLabel("Order number").inputValue(), await page.getByLabel("Email address").inputValue()], ["GA7K2QX9", "buyer@example.com"]);
    answer = (r) => r.abort();
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("alert").filter({ hasText: "We could not reach our server." }).waitFor();
    assert.equal(await page.getByLabel("Order number").inputValue(), "GA7K2QX9");
    await ctx.close();
  });

  test("non-match shows the same code step; any code is refused with the same alert; flag off shows NOT OPEN YET", async () => {
    const env = envFor();
    const { ctx } = await routedContext(browser, { worker: mod.default, env });
    const page = await ctx.newPage();
    await page.goto("/orders/lookup/");
    await page.getByLabel("Order number").fill("ZZ99ZZ99");
    await page.getByLabel("Email address").fill("nobody@example.com");
    await page.getByRole("button", { name: "Send me a code" }).click();
    await page.getByRole("button", { name: "Enter the code" }).click();
    await page.getByLabel("6-digit code").waitFor();
    await page.getByLabel("6-digit code").fill("123456");
    await page.getByRole("button", { name: "Open my order" }).click();
    await page.locator("#lookup-code-error").filter({ hasText: "not right" }).waitFor();
    await ctx.close();

    const off = await routedContext(browser, { worker: mod.default, env: envFor({ ORDER_LOOKUP_ENABLED: undefined }) });
    const p2 = await off.ctx.newPage();
    await p2.goto("/orders/lookup/");
    await p2.getByLabel("Order number").fill("GA7K2QX9");
    await p2.getByLabel("Email address").fill("buyer@example.com");
    await p2.getByRole("button", { name: "Send me a code" }).click();
    await p2.getByText("NOT OPEN YET", { exact: true }).waitFor();
    await off.ctx.close();
  });
}
