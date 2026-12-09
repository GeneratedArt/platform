// The spike page renders a fixture by id, and its hash equals the engine
// harness render of the same recipe. Skips when Playwright is unavailable.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { launch, loadPlaywright, openRef } from "../../api/test/browser/harness.mjs";

execFileSync("node", [new URL("../tools/build_page.mjs", import.meta.url).pathname]);
const { PAGE_HTML } = await import(new URL("../src/page.generated.mjs", import.meta.url).href + "?" + Date.now());
const fx = JSON.parse(readFileSync(new URL("../fixtures/recipe.synthetic-01.json", import.meta.url), "utf8"));
const { browser, skip } = await launch(await loadPlaywright(), "chromium");
after(() => browser?.close());

test("render-page renders synthetic-01 by id, same pixels as the harness", { skip }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route("https://spike.test/**", (r) => r.fulfill({ contentType: "text/html", body: PAGE_HTML }));
  await page.goto("https://spike.test/spike/render-page/");
  const a = await page.evaluate(() => window.__engineRef.renderFixture({ recipe_id: "synthetic-01", style: "flow", steps: 360, width: 600, height: 800 }));
  const ref = await openRef(browser);
  const b = await ref.page.evaluate((j) => window.__engineRef.render(j), { recipe: fx.recipe, style: "flow", captureT: 12000, width: 600, height: 800 });
  assert.equal(a.sha256_pixels, b.sha256_pixels);
  await ref.close(); await ctx.close();
});
