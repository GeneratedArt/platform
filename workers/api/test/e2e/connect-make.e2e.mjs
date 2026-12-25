// REL-205 (#72) browser tests: the connect panel's states against the REL-203 mock provider.
//
// Real Chromium; the real Worker bundle in-process for https://api.generatedart.com; the
// /make/ shell is a harness page (S03 owns the real shell) that mounts the panel exactly as
// docs/contracts/connect-make.md says, with the real ga-ui, ga-make and picker CSS. Every
// navigation to the provider and back is a real browser navigation. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { ORIGIN, caller } from "../helpers/app.mjs";
import { connectHarness, KEY } from "../helpers/connect-browser.mjs";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch {}

if (!playwright) {
  test("connect-make e2e", { skip: "playwright not installed" }, () => {});
} else {
  let chromium;
  before(async () => { chromium = await playwright[process.env.GA_BROWSER || "chromium"].launch(); }); // GA_BROWSER=webkit in connect.yml's WebKit job
  after(async () => { await chromium?.close(); });
  const harness = await connectHarness(() => chromium);
  const { mockProvider, connectApp, inviteCodeHash, envFor, visitor, open, waitState, activeId, rows, goViaProvider, worker } = harness;

  test("granted, keyboard only: consent → leaving → provider → picker; focus, status, no connect param; read ends the grant", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page } = await open(env, v);
    await page.goto("/make/");
    await waitState(page, "consent");
    assert.equal(await activeId(page), "heading");
    const brief = await page.locator("[data-consent-brief]").innerText();
    for (const re of [/up to 30 days/, /Withdraw in one action under Account, Privacy/, /In this browser only/, /We record\s+That you agreed: the purpose, the policy version, the time, that you confirmed your age, and a random receipt id\. No measured value\./i]) assert.match(brief, re);
    await page.keyboard.press("Tab"); // age checkbox
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab"); // Agree and continue
    await page.keyboard.press("Enter");
    await waitState(page, "leaving");
    assert.deepEqual(await page.locator("[data-leaving-scopes] li").allTextContents(), ["Heart rate (synthetic)", "Sleep (synthetic)", "Workouts (synthetic)"]);
    assert.doesNotMatch(await page.locator("#gk-panel-wear").textContent(), /Google/, "Google is named only when it is Google");
    assert.match(await page.locator("#gk-panel-wear").textContent(), /We ask for read access to one window\. Your browser reads it directly; we do not store a token or the data\./);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-leaving-continue")), true);
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(`${ORIGIN}/make/`);
    await waitState(page, "windows");
    assert.equal(new URL(page.url()).search, "", "no connect parameter left in the address bar");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-picker-heading")), true);
    await page.waitForFunction(() => /windows found/.test(document.querySelector("[data-connect-status]")?.textContent ?? ""));
    // Choose the first window by keyboard and continue.
    await page.locator("input[type=radio]").first().focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Make the artwork" }).focus();
    await page.keyboard.press("Enter");
    await waitState(page, "done");
    const s = await page.evaluate(() => window.__series);
    assert.equal(s.source_class, "connect");
    assert.ok(s.n > 100, `readings: ${s.n}`);
    // After the read the grant is ended (after_import) and no token is anywhere in the page's storage.
    await page.waitForFunction(() => true);
    for (let i = 0; i < 20 && rows(env)[0].status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([rows(env)[0].status, rows(env)[0].revoke_reason], ["revoked", "after_import"]);
    const stored = await page.evaluate(async () => {
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      return JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie, dbs });
    });
    assert.ok(!/mt\./.test(stored), "no mock token in storage, cookies or IndexedDB names");
    await ctx.close();
  });

  test("failure states: denied, error and partial each show one primary action; Try again → Connect card; Import instead → Import card", async () => {
    for (const [scenario, st, heading] of [["denied", "denied", "You did not allow access."], ["error", "error", "The connection did not work."], ["partial", "partial", "Some access was not granted."]]) {
      const env = envFor();
      const v = await visitor(env, { consent: true });
      const { ctx, page } = await open(env, v);
      await goViaProvider(page, scenario);
      await page.waitForURL(`${ORIGIN}/make/`);
      await waitState(page, st);
      assert.equal(await page.locator("[data-connect-heading]").textContent(), heading);
      assert.equal(await page.locator(".gk-connect-actions .ga-btn--accent").count(), 1, `${scenario}: one primary action`);
      await page.waitForFunction((x) => document.querySelector("[data-connect-status]")?.textContent === x, heading);
      if (st === "partial") {
        assert.match(await page.locator("#gk-panel-wear").innerText(), /did not allow sleep\.\s+Workouts only/);
        await page.locator("[data-partial-continue]").click();
        await waitState(page, "windows");
        assert.equal(await page.locator("[data-window^=n]").count(), 0, "no nights without sleep access");
        assert.ok((await page.locator("[data-window^=w]").count()) > 0);
        assert.match(await page.locator("[data-missing=sleep]").innerText(), /^Workouts only\. Nights are not listed because access to sleep was not allowed\./);
        assert.doesNotMatch(await page.locator("#gk-panel-wear").innerText(), /Partial coverage/);
        await page.locator("[data-picker-action=reconnect]").click();
        await waitState(page, "leaving");
        assert.equal(rows(env)[0].status, "granted", "reading the notice ends nothing; leaving does (connect-localhost.e2e)");
        await page.locator("[data-leaving-stay]").click();
        await waitState(page, "windows");
      } else if (st === "denied") {
        await page.locator("[data-import-instead]").click();
        assert.equal(await activeId(page), "make-import-card");
      } else {
        await page.locator("[data-try-again]").click();
        await page.waitForFunction(() => document.activeElement?.id === "make-connect-card");
      }
      await ctx.close();
    }
  });

  test("reload after a grant: expired with Reconnect (the spent code is refused, outcome from the token answer)", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    await page.goto("/make/?connect=returned"); // what a reload of the returned page sends
    await waitState(page, "expired");
    await page.locator("[data-reconnect]").waitFor();
    assert.equal(new URL(page.url()).search, "");
    // Item 36: the reload replaces the panel; it never adds a second picker or panel.
    assert.equal(await page.locator("[data-picker-heading]").count(), 0);
    assert.equal(await page.locator("[data-connect-heading]").count(), 1);
    assert.equal(await page.locator("input[type=radio]").count(), 0);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll("[data-connect-heading], [data-picker-heading]").length === 1);
    // Item 35: Reconnect goes back through the same provider only.
    if (await page.locator("[data-reconnect]").count()) await page.locator("[data-reconnect]").click();
    await waitState(page, "leaving");
    const href = await page.locator("[data-leaving-continue]").getAttribute("href");
    assert.match(href, /\/v1\/connect\/mock\/start\?return=make$/, href);
    assert.equal(await page.locator("[data-leaving-continue]").count(), 1, "one way out, to the current provider");
    await ctx.close();
  });

  test("invite-only: invite screen and no /start until a code is redeemed; not_listed → reopening /make/ shows the abandoned notice", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const inviteOnly = { ...mockProvider, access: "invite_only" };
    const app = connectApp({ providers: () => [inviteOnly] });
    const { ctx, page, seen } = await open(env, v, { connectHandler: { fetch: (r, e, c) => app.fetch(r, e, c) } });
    await page.goto("/make/");
    await waitState(page, "invite");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    await page.locator("[data-invite-code]").fill("wrong-code");
    await page.locator("[data-invite-submit]").click();
    await page.locator("[data-invite-error]", { hasText: "did not work" }).waitFor();
    const code = "INVITE-" + randomBytes(4).toString("hex");
    env.CONSUMER_DB.raw.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES (?, 'mock', ?, ?)").run(randomBytes(8).toString("hex"), await inviteCodeHash(KEY, code), 1);
    await page.locator("[data-invite-code]").fill(code);
    await page.locator("[data-invite-submit]").click();
    await waitState(page, "leaving");
    assert.equal(seen.some((x) => x.includes("/start")), false, "still no /start before Continue");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "not_listed", exact: true }).click();
    await page.getByText("This app is not available to your account.").waitFor();
    await page.goto("/make/"); // the person comes back on their own
    await waitState(page, "abandoned");
    assert.equal(await page.locator(".gk-connect-actions .ga-btn--accent").textContent(), "Import a file instead");
    await ctx.close();
  });

  test("consent declined: Not now makes no /start call, creates no attempt, returns focus to the Connect card", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page, seen } = await open(env, v);
    await page.goto("/make/");
    await waitState(page, "consent");
    assert.equal(await page.locator("[data-consent-agree]").isDisabled(), true);
    await page.locator("[data-consent-not-now]").click();
    assert.equal(await activeId(page), "make-connect-card");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    assert.equal(rows(env).length, 0);
    await ctx.close();
  });

  test("data states: no_device, empty, stale, timezone and partial_data", async () => {
    const cases = [
      ["no_device", "nodevice", /no wearable linked/],
      ["empty", "empty", /No nights or workouts yet/],
      ["stale", "stale", /The newest data is from \w+day \d+ \w+\. Sync the device app, then refresh\./],
      ["timezone", "windows", /crosses a change of UTC offset/],
      ["partial_data", "windows", /Choose one window/],
    ];
    for (const [data, st, text] of cases) {
      const env = envFor();
      const v = await visitor(env, { consent: true });
      const { ctx, page } = await open(env, v, { data });
      await goViaProvider(page, "granted");
      await waitState(page, st);
      assert.match(await page.locator("#gk-panel-wear").textContent(), text, data);
      if (data === "stale") assert.equal(await page.locator("[data-refresh]").count(), 1);
      if (data === "empty") { await page.locator("[data-another-source]").click(); assert.equal(await activeId(page), "make-connect-card"); }
      if (data === "no_device") assert.equal(await page.locator(".gk-connect-actions .ga-btn--accent").textContent(), "Import a file instead");
      if (data === "timezone") assert.match(await page.locator("[data-window=n1]").textContent(), /UTC\+1.*UTC\+2|\+01:00.*\+02:00/);
      if (data === "partial_data") {
        await page.locator("input[type=radio]").first().check();
        await page.getByRole("button", { name: "Make the artwork" }).click();
        await waitState(page, "done");
        assert.ok((await page.evaluate(() => window.__series.n)) > 50);
      }
      await ctx.close();
    }
  });

  test("a 401 while reading (mock revoked_401): expired with Reconnect; the row ends as provider_401", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v, { data: "revoked_401" });
    await goViaProvider(page, "granted");
    await waitState(page, "expired");
    await page.locator("[data-reconnect]").waitFor();
    for (let i = 0; i < 20 && rows(env)[0].revoke_reason !== "provider_401"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(rows(env)[0].revoke_reason, "provider_401");
    await ctx.close();
  });

  test("a stalled provider (item 18): the list read times out to Try again; Cancel on the list does the same at once; the retry reads the list", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    await ctx.addInitScript(() => { window.GA_PROVIDER_TIMEOUT_MS = 1500; });
    let hang = true;
    const held = [];
    await page.route("**/v1/connect/mock/provider/windows**", (route) => (hang ? held.push(route) : route.fallback()));
    await goViaProvider(page, "granted");
    await waitState(page, "reading");
    assert.equal(await page.locator("[data-list-cancel]").count(), 1, "the list screen has an action");
    await waitState(page, "error");
    assert.equal(await page.locator("[data-connect-heading]").textContent(), "The provider took too long to answer.");
    assert.equal(await page.locator("[data-try-again]").count(), 1);
    // Item 34: focus lands on the state heading (contract: every state change), and the next Tab is Try again.
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-connect-heading")), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-try-again")), true);
    assert.ok(held.length >= 1, "the windows request was held");
    // Try again while still stalled, then Cancel: same screen at once, nothing read.
    await page.locator("[data-try-again]").click();
    await waitState(page, "reading");
    await page.locator("[data-list-cancel]").click();
    await waitState(page, "error");
    assert.equal(await page.locator("[data-connect-heading]").textContent(), "Reading the windows was cancelled.");
    // The provider answers again: Try again reaches the windows with the same token.
    hang = false;
    await page.locator("[data-try-again]").click();
    await waitState(page, "windows");
    assert.equal(await page.evaluate(() => window.__series ?? null), null, "nothing was read");
    for (const r of held) await r.abort().catch(() => {});
    await ctx.close();
  });

  test("consent withdrawn while at the provider (item 33): on return the panel asks for consent again, nothing is exchanged or read; agreeing again connects", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page, seen } = await open(env, v);
    await page.goto("/make/");
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    const call = caller(worker, env);
    const cookie = `__Host-ga_c=${v.token}`;
    const given = (await call("GET", "/v1/consents", { cookie, origin: null })).json.consents.find((c) => c.purpose === "make_artwork" && c.state === "given");
    assert.ok(given, "precondition: a given make_artwork consent");
    const w = await call("POST", `/v1/consents/${given.id}/withdraw`, { cookie, body: {} });
    assert.ok(w.status === 200 || w.status === 201, `withdraw: ${w.status}`);
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await waitState(page, "consent");
    assert.match(await page.locator("#gk-panel-wear").textContent(), /Your consent was withdrawn, so nothing was read\./);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-connect-heading")), true);
    assert.equal(rows(env).length, 1);
    assert.equal(rows(env)[0].granted_at, null, "the code was never exchanged");
    assert.deepEqual(seen.filter((x) => /\/provider\/windows/.test(x)), [], "nothing was read");
    await page.locator("#gk-panel-wear input[type=checkbox]").check();
    await page.locator("[data-consent-agree]").click();
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await waitState(page, "windows");
    assert.equal(rows(env).length, 2, "a fresh attempt after the new consent");
    await ctx.close();
  });

  test("leaving for the connections page and coming Back (item 96): the old windows never return, and a page restored from the back/forward cache shows the ended connection", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    assert.ok((await page.locator("input[type=radio]").count()) > 0);
    // Real navigation away and Back: whether the browser restores from its back/forward cache
    // or loads the page again, no window of the ended grant may be offered.
    await page.goto("/account/connections/");
    // The keepalive revoke sent during the unload is not routed by this harness (Playwright stops
    // routing for a page that is going away), so the row is checked on the driven path below;
    // the keepalive itself is pinned by connect.disconnect.test 'client flow: … pagehide uses keepalive'.
    await page.goBack();
    await page.waitForFunction(() => !!document.querySelector("[data-connect-state]")?.dataset.connectState);
    const st = await page.locator("[data-connect-state]").first().getAttribute("data-connect-state");
    assert.ok(!["windows", "reading", "done"].includes(st), `after Back the panel is at "${st}"`);
    assert.equal(await page.locator("input[type=radio]").count(), 0);
    // The cache-restore path itself, driven directly (headless Chromium may not keep this page in
    // its back/forward cache): pagehide with a live token, then pageshow persisted.
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await waitState(page, "expired");
    assert.match(await page.locator("[data-connect-heading]").textContent(), /The connection has ended\./);
    assert.equal(await page.locator("input[type=radio]").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-connect-heading")), true);
    assert.equal(await page.locator("[data-reconnect]").count(), 1);
    for (let i = 0; i < 40 && rows(env).at(-1).status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(rows(env).at(-1).status, "revoked");
    await ctx.close();
  });

  test("Continue pressed twice (item 14): one provider trip, one granted attempt, the panel ends on the windows", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    await page.goto("/make/");
    const { enterConnect } = harness;
    await enterConnect(page);
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").dblclick();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await waitState(page, "windows");
    const rs = rows(env);
    assert.equal(rs.filter((r) => r.status === "granted").length, 1, JSON.stringify(rs.map((r) => r.status)));
    assert.ok(rs.every((r) => ["granted", "expired"].includes(r.status)), "a superseded start is ended, none left open");
    assert.doesNotMatch(page.url(), /connect=/, "the return parameter is removed");
    await ctx.close();
  });

  for (const width of [390, 320]) {
    test(`narrow ${width}px (Chromium, touch): one column, no horizontal scroll, controls ≥ 44 px`, async () => {
      for (const [consent, st, data] of [[false, "consent"], [true, "leaving"], [true, "stale", "stale"], [true, "windows"]]) {
        const env = envFor();
        const v = await visitor(env, { consent });
        const { ctx, page } = await open(env, v, { width, touch: true, data });
        if (st === "consent" || st === "leaving") { await page.goto("/make/"); await waitState(page, st); }
        else { await goViaProvider(page, "granted"); await waitState(page, st); }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `${st}: horizontal overflow ${overflow}px`);
        const small = await page.evaluate(() => [...document.querySelectorAll("#gk-panel-wear button, #gk-panel-wear a.ga-btn, #gk-panel-wear input[type=checkbox], #gk-panel-wear input[type=radio]")]
          .filter((e) => e.offsetParent !== null)
          .map((e) => { const r = (e.closest("label") ?? e).getBoundingClientRect(); const lab = e.id ? document.querySelector(`label[for="${e.id}"]`)?.getBoundingClientRect() : null; return { t: e.textContent?.trim() || e.getAttribute("type"), h: Math.max(r.height, lab?.height ?? 0) }; })
          .filter((x) => x.h < 44));
        assert.deepEqual(small, [], `${st}: controls under 44 px`);
        await ctx.close();
      }
    });
  }
}
