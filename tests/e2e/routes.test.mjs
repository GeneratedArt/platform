// REL-601 (#95): every built route has an inbound link (or is listed as
// intentionally unlinked), every internal link in the built pages and the
// client bundles resolves to a built page, the dashboard card reaches the
// Studio, any handle has a profile page, and /@handle/ falls back to it.
// Synthetic users and projects; all network mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { launch, openPage, serveSite, mockApi, settle, PROD_HOST, SITE_DIR, ROOT } from "./lib/harness.mjs";

// Targets the link crawl already allows while their page lands in another PR
// (scripts/link_crawl.allow.txt, REL-601 #95; shrink-only there).
const ALLOW_FILE = join(ROOT, "scripts/link_crawl.allow.txt");
const CRAWL_ALLOW = new Set(existsSync(ALLOW_FILE) ? readFileSync(ALLOW_FILE, "utf8").split("\n").map((l) => l.split("#")[0].trim()).filter(Boolean) : []);

// Not linked on purpose: framed or opened by other pages' code, admin
// tooling behind Access, or error pages.
const UNLINKED = new Set(["/404.html", "/studio/preview/", "/embed/view/", "/admin/stats/", "/u/",
  // REL-304 (#35) engine reference harness: noindex, driven by a script call, not a page anyone navigates to.
  "/engine/ref/",
  // REL-509 (#76) operations workbench behind Cloudflare Access: noindex, reached by operators directly.
  "/admin/", "/admin/orders/", "/admin/orders/view/", "/admin/audit/"]);

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

function htmlFiles(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "assets") htmlFiles(p, out); }
    else if (n.endsWith(".html")) out.push(p);
  }
  return out;
}
const routeOf = (f) => "/" + relative(SITE_DIR, f).replace(/index\.html$/, "");
const resolves = (path) => {
  const f = join(SITE_DIR, path);
  return (existsSync(f) && statSync(f).isFile()) || existsSync(join(f, "index.html")) || existsSync(f + ".html");
};
// Internal hrefs, and "/path/…" strings in client bundles that build links.
const hrefsIn = (html) => [...html.matchAll(/href="(\/[^"#?]*)/g)].map((m) => m[1]);
// A control that names its destination in data-checkout (the proof page, #182) links there once its script enables it.
const navTargetsIn = (html) => [...hrefsIn(html), ...[...html.matchAll(/data-checkout="(\/[^"#?]*)"/g)].map((m) => m[1])];
const bundleLinks = () => readdirSync(join(SITE_DIR, "assets/js")).filter((n) => /^ga-.*\.js$/.test(n))
  .flatMap((n) => {
    const src = readFileSync(join(SITE_DIR, "assets/js", n), "utf8");
    // href="…" in template strings, and {href:"…"} in element helpers (minified h("a", {href: …})).
    const hrefs = [...src.matchAll(/href[=:]\\?["'`](\/[a-z][a-z0-9/_-]*\/)(?:[?"'`])/g)].map((m) => m[1]);
    // Query-string routes built in code: "/galleries/show/?slug=", "/p/?id=".
    const routes = [...src.matchAll(/["'`](\/[a-z][a-z0-9/_-]*\/)\?[a-z_]+=/g)].map((m) => m[1]);
    return [...hrefs, ...routes].map((path) => ({ from: n, path }));
  });

// Routes a bundle already links to whose page lands with another session's PR. Each entry names
// that PR; the test fails once the page is built, so the entry is removed when it lands.
const PENDING_PAGE = new Map([
  ["/account/connections/", "S04 connections page (REL-207), GeneratedArt/platform#211"],
]);

test("every internal link in built pages and client bundles resolves to a built page", () => {
  for (const [p, why] of PENDING_PAGE) assert.ok(!resolves(p), `${p} is built now (${why}); remove it from PENDING_PAGE`);
  const broken = [];
  for (const f of htmlFiles(SITE_DIR)) {
    if (f.endsWith("404.html")) continue;
    for (const h of hrefsIn(readFileSync(f, "utf8"))) {
      if (h.startsWith("//") || /\.(xml|txt|png|svg|ico|json|webmanifest)$/.test(h) || h.startsWith("/assets/")) continue;
      if (!resolves(h) && !CRAWL_ALLOW.has(h.split(/[?#]/)[0])) broken.push(`${routeOf(f)} → ${h}`);
    }
  }
  for (const { from, path } of bundleLinks()) if (!resolves(path) && !CRAWL_ALLOW.has(path.split(/[?#]/)[0]) && !PENDING_PAGE.has(path)) broken.push(`${from} → ${path}`);
  assert.deepEqual([...new Set(broken)], []);
});

test("no client bundle or page emits a pretty path that only resolves through 404.html", () => {
  const bad = [];
  for (const n of readdirSync(join(SITE_DIR, "assets/js")).filter((n) => /^ga-.*\.js$/.test(n))) {
    const src = readFileSync(join(SITE_DIR, "assets/js", n), "utf8");
    if (/href=\\?["'`]\/@\$\{|`\/@\$\{/.test(src)) bad.push(`${n}: /@\${handle}/`);
    if (/["'`]\/galleries\/\$\{/.test(src)) bad.push(`${n}: /galleries/\${slug}/`);
    if (/["'`]\/briefs\/\$\{/.test(src)) bad.push(`${n}: /briefs/\${id}/`);
    if (/["'`]\/p\/\$\{/.test(src)) bad.push(`${n}: /p/\${id}/`);
  }
  assert.deepEqual(bad, []);
});

test("every built route has an inbound link from another page, the nav, or a bundle — or is listed as unlinked", () => {
  const inbound = new Map();
  const add = (to, from) => { const k = to.endsWith("/") || to.endsWith(".html") ? to : to + "/"; if (!inbound.has(k)) inbound.set(k, new Set()); inbound.get(k).add(from); };
  for (const f of htmlFiles(SITE_DIR)) { const r = routeOf(f); for (const h of navTargetsIn(readFileSync(f, "utf8"))) if (h !== r) add(h, r); }
  for (const { from, path } of bundleLinks()) add(path, from);
  const orphans = htmlFiles(SITE_DIR).map(routeOf)
    .filter((r) => r !== "/" && !UNLINKED.has(r) && !r.startsWith("/@") && !inbound.has(r));
  assert.deepEqual(orphans, []);
  for (const r of ["/claim/", "/mint/", "/models/mine/"]) assert.ok(inbound.has(r) || [...inbound.keys()].some((k) => k.startsWith(r)), `${r} has an inbound link`);
});

test("/ai/ and the footer do not link to the bare Studio", () => {
  for (const p of ["ai", "models", "explore"]) {
    assert.doesNotMatch(readFileSync(join(SITE_DIR, p, "index.html"), "utf8"), /href="\/studio\/"/, p);
  }
});

const MAKER = { status: 200, json: { user: { id: 7, address: "0x0", handle: "synthetic-maker", bio: null, avatar_url: null } } };
const PROJECT = { id: 4242, owner_id: 7, slug: "synthetic", title: "Synthetic sketch", description: null, engine: "p5", license: "CC-BY-4.0", status: "active", repo_url: null, repo_full: null, cover_url: null, created_at: 1, updated_at: 1 };

test("/dashboard/projects/ card: Open in Studio opens /studio/?project=ID and the sketch loads", async () => {
  const api = mockApi({
    "GET /v1/me": MAKER,
    "GET /v1/projects/mine": { status: 200, json: { projects: [PROJECT] } },
    "GET /v1/projects/4242/file": { status: 200, json: { file: { path: "sketch.js", content: "// synthetic\nfunction setup(){}", sha: "abc" }, project: { id: 4242, title: "Synthetic sketch", slug: "synthetic", engine: "p5", repo_url: null, status: "active" } } },
  });
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), api, viewport: { width: 390, height: 844 }, hasTouch: true });
  await page.goto(origin() + "/dashboard/projects/");
  const link = page.locator('[data-project-id="4242"] [data-open-studio]');
  await assert.doesNotReject(link.waitFor());
  assert.equal(await link.getAttribute("href"), "/studio/?project=4242");
  assert.equal(await page.locator('[data-project-id="4242"] a[href="/p/?id=4242"]').count(), 1);
  const box = await link.boundingBox();
  assert.ok(box.height >= 44, `Open in Studio target ${box.height}px`);
  await link.focus();
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none" || getComputedStyle(document.activeElement).boxShadow !== "none"), true, "visible focus");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/studio\/\?project=4242$/);
  await settle(page, 600);
  assert.ok(log.some((r) => r.path === "/v1/projects/4242/file"), "sketch requested");
  await context.close();
});

test("bare /studio/ points at the project list, not 'Missing ?project=ID'", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/studio/");
  await settle(page, 500);
  assert.doesNotMatch(await page.textContent("body"), /Missing \?project=ID/);
  assert.equal(await page.locator('#ga-studio-meta a[href="/dashboard/projects/"]').count(), 1);
  await context.close();
});

test("/u/?handle= shows any handle from the API; an unknown handle shows not-found with a link to search", async () => {
  const api = mockApi({
    "GET /v1/users/synthetic-handle": { status: 200, json: { user: { id: 9, handle: "synthetic-handle", display_name: "Synthetic Person", bio: "Made up for a test.", avatar_url: null, cover_image: null, socials: [], created_at: 1 }, counts: { followers: 3, following: 1 } } },
    "GET /v1/users/nobody-here": { status: 404, json: { error: "not_found" } },
  });
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api });
  const r = await page.goto(origin() + "/u/?handle=synthetic-handle");
  assert.equal(r.status(), 200);
  await page.waitForFunction(() => document.querySelector(".ga-profile-name")?.textContent === "Synthetic Person");
  assert.equal(await page.textContent(".ga-profile-handle"), "@synthetic-handle");
  await page.goto(origin() + "/u/?handle=nobody-here");
  await assert.doesNotReject(page.getByText("No one on GeneratedArt has the handle @nobody-here.").waitFor());
  assert.equal(await page.locator('a[href="/search/"]').first().isVisible(), true);
  await context.close();
});

test("/@handle/ without an author page lands on /u/; /@ga-smoke/ keeps its static page; gallery pretty paths still work", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/@synthetic-handle/");
  await page.waitForURL(/\/u\/\?handle=synthetic-handle$/);
  // The Workers assets layer serves this path as /%40synthetic-handle/
  // (see tests/e2e/wrangler-headers.test.mjs); the fallback must match it.
  await page.goto(origin() + "/%40Synthetic-Handle/");
  await page.waitForURL(/\/u\/\?handle=synthetic-handle$/);
  const smoke = await page.goto(origin() + "/@ga-smoke/");
  assert.equal(smoke.status(), 200);
  await page.goto(origin() + "/galleries/synthetic-slug/");
  await page.waitForURL(/\/galleries\/show\/\?slug=synthetic-slug$/);
  await context.close();
});
