// /make/ step 1 flows for e2e tests (REL-106 #48): three ways in, nothing chosen on load.
// Import goes through S04's import panel and window picker; "Make the artwork" lands on step 2.

/** Import a file (Playwright setInputFiles payload or path) and continue from the picker. */
export async function importOwn(page, file, { timeout = 15000 } = {}) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", file);
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout });
  const radios = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await radios.first().isChecked())) await radios.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])', { timeout });
}

/** Choose the example path and one example window; stays on step 1. */
export async function chooseExample(page, id = "marathon") {
  await page.click('button[data-path="example"]');
  await page.click(`[data-win="${id}"]`);
}

/** A generated CSV: a slow wave, one reading a minute. Synthetic, no real signal. */
export function syntheticCsv(n = 300) {
  const rows = ["time,value"];
  for (let i = 0; i < n; i++) rows.push(`${new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()},${(50 + 10 * Math.sin(i / 20) + ((i * 7919) % 13) / 4).toFixed(2)}`);
  return rows.join("\n");
}
