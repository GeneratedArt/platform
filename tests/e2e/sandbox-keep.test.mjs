// REL-601 (#95): /sandbox/ "Keep it" no longer discards the sketch. It rides
// to /studio/new/?from=sandbox in this tab and becomes a project whose first
// commit is the sketch. Maker session and API are mocked; nothing real is
// created.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, openPage, serveSite, mockApi, PROD_HOST } from "./lib/harness.mjs";

const maker = { status: 200, json: { user: { id: 7, address: "0x0000000000000000000000000000000000000007", handle: "synthetic-maker" } } };
const SKETCH = "// synthetic sandbox sketch\nfunction setup(){createCanvas(200,200)}\nfunction draw(){background(20)}";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

async function keepFromSandbox(page) {
  await page.goto(origin() + "/sandbox/?seed=77");
  await page.fill("textarea[data-code]", SKETCH);
  await page.click("a[data-keep]");
  await page.waitForURL(/\/studio\/new\/\?from=sandbox$/);
}

test("signed in: Keep it → title → one project, first commit is the sketch → Studio", async () => {
  let commitBody = null, creates = 0;
  const api = (url, method) => {
    if (url.pathname === "/v1/me") return maker;
    if (method === "POST" && url.pathname === "/v1/projects") { creates++; return { status: 201, json: { project: { id: 314 } } }; }
    if (url.pathname === "/v1/projects/314/file") return { status: 200, json: { file: { sha: "synthetic-sha" } } };
    if (method === "POST" && url.pathname === "/v1/projects/314/commit") return { status: 200, json: { ok: true } };
    return mockApi()(url, method);
  };
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), api });
  try {
    await keepFromSandbox(page);
    await page.waitForSelector("[data-from-sandbox]:not([hidden])");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-kept-h", "focus moves to the kept-sketch heading");
    assert.equal(await page.textContent("[data-kept-seed]"), "77");
    assert.equal((await page.textContent("[data-code]")).trim(), SKETCH);
    // Nothing is sent before the maker asks.
    assert.equal(log.filter((r) => r.method === "POST").length, 0);
    await page.fill("form[data-keep-form] input[name=title]", "Synthetic keep");
    await page.click("form[data-keep-form] button[type=submit]");
    await page.waitForURL(/\/studio\/\?project=314$/);
    const commit = log.find((r) => r.method === "POST" && r.path === "/v1/projects/314/commit");
    commitBody = JSON.parse(commit.body);
    assert.equal(commitBody.content, SKETCH);
    assert.equal(commitBody.sha, "synthetic-sha");
    assert.equal(creates, 1);
    assert.equal(JSON.parse(log.find((r) => r.path === "/v1/projects").body).engine, "p5");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga:sandbox:keep")), null, "cleared after the commit");
  } finally { await context.close(); }
});

test("a failed commit keeps the sketch and the retry reuses the same project", async () => {
  let commits = 0, creates = 0;
  const api = (url, method) => {
    if (url.pathname === "/v1/me") return maker;
    if (method === "POST" && url.pathname === "/v1/projects") { creates++; return { status: 201, json: { project: { id: 315 } } }; }
    if (url.pathname === "/v1/projects/315/file") return { status: 200, json: { file: { sha: "s" } } };
    if (method === "POST" && url.pathname === "/v1/projects/315/commit") return ++commits === 1 ? { status: 502, json: { error: "github_unavailable" } } : { status: 200, json: {} };
    return mockApi()(url, method);
  };
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api });
  try {
    await keepFromSandbox(page);
    await page.fill("form[data-keep-form] input[name=title]", "Retry");
    await page.click("form[data-keep-form] button[type=submit]");
    await page.waitForFunction(() => /not saved \(502\)/.test(document.querySelector("[data-keep-status]").textContent));
    assert.ok(await page.evaluate(() => !!sessionStorage.getItem("ga:sandbox:keep")), "still kept");
    await page.click("form[data-keep-form] button[type=submit]");
    await page.waitForURL(/\/studio\/\?project=315$/);
    assert.equal(creates, 1);
    assert.equal(commits, 2);
  } finally { await context.close(); }
});

test("signed out: the notice says the sketch is kept in this tab; nothing is posted", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), api: mockApi() });
  try {
    await keepFromSandbox(page);
    await page.waitForSelector("[data-signed-out]:not([hidden]) [data-kept-note]:not([hidden])");
    assert.equal(log.filter((r) => r.method === "POST").length, 0);
    assert.ok(await page.evaluate(() => !!sessionStorage.getItem("ga:sandbox:keep")));
  } finally { await context.close(); }
});

test("discard clears it; /studio/new/ without ?from=sandbox ignores a kept sketch", async () => {
  const api = (url, method) => (url.pathname === "/v1/me" ? maker : mockApi()(url, method));
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api });
  try {
    await keepFromSandbox(page);
    await page.goto(origin() + "/studio/new/");
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => document.querySelector("[data-from-sandbox]").hidden));
    await page.goto(origin() + "/studio/new/?from=sandbox");
    await page.waitForSelector("[data-from-sandbox]:not([hidden])");
    await page.click("[data-discard]");
    assert.ok(await page.evaluate(() => document.querySelector("[data-from-sandbox]").hidden));
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga:sandbox:keep")), null);
  } finally { await context.close(); }
});

test("an empty sketch is not carried: the sandbox says so and stays", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api: mockApi() });
  try {
    await page.goto(origin() + "/sandbox/");
    await page.fill("textarea[data-code]", "   ");
    await page.click("a[data-keep]");
    await page.waitForFunction(() => /empty/.test(document.querySelector("[data-status]").textContent));
    assert.match(page.url(), /\/sandbox\/$/);
  } finally { await context.close(); }
});
