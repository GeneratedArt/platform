// REL-207 (#73), REL-608b (#74): nothing from a grant outlives a disconnect in the browser.
//
// Connect → windows on screen → Disconnect from the picker → the old windows are gone from the
// page, from storage and from the old token's reach (401) → reload shows no data → connect again
// lists the new grant's windows only. Real Chromium, the real Worker bundle in-process, the mock
// provider (REL-203) with its synthetic windows; the /make/ page is the harness mount (S03 owns
// the real shell). Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import { API, connectHarness } from "../helpers/connect-browser.mjs";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch {}

if (!playwright) {
  test("connect-disconnect-stale e2e", { skip: "playwright not installed" }, () => {});
} else {
  let chromium;
  before(async () => { chromium = await playwright.chromium.launch(); });
  after(async () => { await chromium?.close(); });
  const { envFor, visitor, open, waitState, rows, goViaProvider } = await connectHarness(() => chromium);

  /** Everything the browser keeps for this origin, as one string to search. */
  const kept = (page) => page.evaluate(async () => {
    const dbs = indexedDB.databases ? await indexedDB.databases() : [];
    const cache = "caches" in self ? await caches.keys() : [];
    return JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie, dbs, cache, series: window.__series ?? null });
  });
  const windowLabels = (page) => page.locator("#gk-panel-wear input[type=radio]").evaluateAll((xs) => xs.map((x) => x.closest("label")?.textContent?.trim() ?? x.value));

  test("disconnect from the picker: old windows leave the page and storage, the old token is refused, reload shows no data, a new grant lists only its own windows", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    const bearers = new Set();
    page.on("request", (r) => { const a = r.headers().authorization; if (a && r.url().startsWith(API)) bearers.add(a); });

    // 1. First grant: windows on screen.
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    const first = await windowLabels(page);
    assert.ok(first.length > 0, "the first grant lists windows");
    assert.equal(bearers.size, 1, "one provider token used by the page");
    const [oldBearer] = bearers;
    assert.deepEqual([rows(env).length, rows(env)[0].status], [1, "granted"]);

    // 2. Disconnect from the picker.
    await page.locator("[data-connect-disconnect]").click();
    await page.waitForFunction(() => /^Disconnected\.$/.test(document.querySelector("[data-connect-heading]")?.textContent?.trim() ?? ""));
    await waitState(page, "disconnected");
    assert.equal(await page.locator("#gk-panel-wear input[type=radio]").count(), 0, "no window left in the panel");
    const panelText = await page.locator("#gk-panel-wear").textContent();
    for (const label of first) assert.ok(!panelText.includes(label), `window "${label}" still shown after disconnect`);
    const stored = await kept(page);
    assert.ok(!/mt\./.test(stored), "no token in storage, cookies, IndexedDB names or caches");
    assert.ok(!first.some((l) => stored.includes(l)), "no window label in browser storage");
    assert.match(stored, /"series":null/, "no series handed to the shell");
    for (let i = 0; i < 20 && rows(env)[0].status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([rows(env)[0].status, rows(env)[0].revoke_reason], ["revoked", "user_disconnect"]);

    // 3. The old token no longer reads anything.
    const dataUrl = `${API}/v1/connect/mock/provider/windows`;
    const status = await page.evaluate(async ([u, a]) => (await fetch(u, { headers: { authorization: a } })).status, [dataUrl, oldBearer]);
    assert.equal(status, 401, "old token refused by the provider");

    // 4. Reload: the panel starts over with no data.
    await page.goto("/make/");
    await page.waitForFunction(() => !!document.querySelector("[data-connect-state]")?.dataset.connectState);
    const after = await page.locator("[data-connect-state]").first().getAttribute("data-connect-state");
    assert.ok(!["windows", "done", "reading"].includes(after), `after reload the panel is at "${after}"`);
    assert.equal(await page.locator("#gk-panel-wear input[type=radio]").count(), 0);

    // 5. A new grant lists the new grant's windows, read with a new token.
    bearers.clear();
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    assert.equal(bearers.size, 1);
    assert.ok(!bearers.has(oldBearer), "the new grant uses a new token");
    assert.ok((await windowLabels(page)).length > 0);
    const st = rows(env).map((r) => r.status);
    assert.deepEqual(st.sort(), ["granted", "revoked"], `rows: ${st}`);
    await ctx.close();
  });
}
