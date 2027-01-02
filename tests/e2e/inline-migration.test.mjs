// REL-607b (#98): maker pages no longer carry inline glue. Each page is
// served with a strict CSP (script-src 'self', no 'unsafe-inline') and must
// still call its bundle's mount function with the right root, follow its
// redirect, or run its page script. API is mocked; nothing real is signed in.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium, openPage, serveSite, mockApi, PROD_HOST } from "./lib/harness.mjs";

// The strict CSP is added by fulfilling the document from Playwright, which
// Chromium then treats as a public page loading loopback subresources;
// switch the local-network check off for this browser only.
const launch = () => chromium.launch({ args: [`--host-resolver-rules=MAP ${PROD_HOST} 127.0.0.1`, "--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessRespectPreflightResults"] });

const STRICT = "default-src 'self'; script-src 'self'; connect-src 'self' https://api.generatedart.com; style-src 'self' 'unsafe-inline'; img-src * data: blob:; frame-src 'self'; font-src 'self'";
const maker = { status: 200, json: { user: { id: 7, address: "0x0000000000000000000000000000000000000007", handle: "synthetic-maker", bio: null, avatar_url: null } } };

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

// Record every call into a GA* global, and every CSP violation.
const TRAP = (names) => {
  window.__mounts = [];
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  for (const name of names) {
    let held;
    Object.defineProperty(window, name, {
      configurable: true,
      get: () => held,
      set: (v) => {
        held = new Proxy(v, {
          get(t, k) {
            const f = t[k];
            if (typeof f !== "function") return f;
            return (...a) => {
              const o = a[0] || {};
              const ids = {};
              for (const [key, val] of Object.entries(o)) if (val && val.nodeType === 1) ids[key] = val.id;
              window.__mounts.push({ g: name, fn: String(k), keys: Object.keys(o).sort(), ids, apiBase: o.apiBase, projectId: o.projectId, mode: o.mode });
              return f.apply(t, a);
            };
          },
        });
      },
    });
  }
};

async function strictPage(api = mockApi()) {
  const o = await openPage(browser, { siteOrigin: origin(), api });
  // Registered after openPage's catch-all, so it wins for site documents.
  await o.context.route((u) => u.origin === origin(), async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const r = await route.fetch({ url: route.request().url().replace(`//${PROD_HOST}:`, "//127.0.0.1:") });
    return route.fulfill({ response: r, headers: { ...r.headers(), "content-security-policy": STRICT } });
  });
  return o;
}

const GLOBALS = ["GAProfile", "GABriefs", "GAProfileEditor", "GADashboard", "GADatasets", "GAExplore", "GAGalleries", "GAMint", "GAModels", "GAProjectDetail", "GASearch", "GAStudio", "GATokenDetail", "GAWallet"];

const CASES = [
  ["/@ga-curator/", "GAProfile", "mount", { rootEl: "ga-profile-root" }],
  ["/briefs/", "GABriefs", "mountList", { rootEl: "ga-briefs-root" }],
  ["/briefs/new/", "GABriefs", "mountNew", { rootEl: "ga-briefs-root" }],
  ["/briefs/show/?id=1", "GABriefs", "mountDetail", { rootEl: "ga-briefs-root" }],
  ["/dashboard/profile/", "GAProfileEditor", "mount", { formEl: "ga-profile-editor", signedOutEl: "ga-profile-editor-signed-out" }],
  ["/dashboard/projects/", "GADashboard", "mount", { rootEl: "ga-dashboard-root" }, ["onUnauthenticated"]],
  ["/datasets/", "GADatasets", "mount", { rootEl: "ga-datasets-root" }, ["mode", "onUnauthenticated"], "library"],
  ["/datasets/detail/?id=1", "GADatasets", "mount", { rootEl: "ga-dataset-detail-root" }, ["mode", "onUnauthenticated"], "detail"],
  ["/explore/", "GAExplore", "mount", { rootEl: "ga-explore-root" }],
  ["/galleries/", "GAGalleries", "mountList", { rootEl: "ga-galleries-root" }],
  ["/galleries/new/", "GAGalleries", "mountNew", { rootEl: "ga-galleries-root" }],
  ["/galleries/edit/?slug=x", "GAGalleries", "mountEdit", { rootEl: "ga-galleries-root" }],
  ["/galleries/show/?slug=x", "GAGalleries", "mountDetail", { rootEl: "ga-galleries-root" }],
  ["/mint/?id=1", "GAMint", "start", {}],
  ["/models/", "GAModels", "mount", { rootEl: "ga-models-root" }, ["mode"], "catalogue"],
  ["/models/mine/", "GAModels", "mount", { rootEl: "ga-models-root" }, ["mode"], "mine"],
  ["/models/detail/?id=1", "GAModels", "mount", { rootEl: "ga-model-detail-root" }, ["mode"], "detail"],
  ["/p/?id=1", "GAProjectDetail", "mount", { rootEl: "ga-project-root" }],
  ["/search/?q=x", "GASearch", "mount", { rootEl: "ga-search-root" }],
  ["/studio/?project=42", "GAStudio", "mount", {}, ["onUnauthenticated", "projectId"]],
  ["/t/?id=1", "GATokenDetail", "mount", { rootEl: "ga-token-root" }],
  ["/wallet/", "GAWallet", "mount", { rootEl: "ga-wallet-root" }, ["onUnauthenticated"]],
];

test("each migrated page mounts its bundle under script-src 'self' with the same options as before", async () => {
  const { context, page } = await strictPage();
  await context.addInitScript(TRAP, GLOBALS);
  try {
    for (const [path, g, fn, ids, extra = [], mode] of CASES) {
      await page.goto(origin() + path);
      await page.waitForFunction((want) => window.__mounts.some((x) => x.g === want), g, { timeout: 8000 });
      const calls = await page.evaluate(() => window.__mounts);
      const call = calls.find((x) => x.g === g && x.fn === fn);
      assert.ok(call, `${path}: ${g}.${fn} called (got ${JSON.stringify(calls.map((c) => c.g + "." + c.fn))})`);
      assert.deepEqual(call.ids, ids, `${path}: elements`);
      assert.deepEqual(call.keys, ["apiBase", ...Object.keys(ids), ...extra].sort(), `${path}: option keys`);
      assert.equal(call.apiBase, "https://api.generatedart.com", `${path}: apiBase`);
      if (mode) assert.equal(call.mode, mode, path);
      if (g === "GAStudio") assert.equal(call.projectId, 42);
      const csp = await page.evaluate(() => window.__csp.filter((v) => v.startsWith("script-src")));
      assert.deepEqual(csp, [], `${path}: no script blocked`);
    }
  } finally { await context.close(); }
});

test("signed-out handlers still swap the root for the signed-out block (wallet, studio)", async () => {
  const { context, page } = await strictPage();
  try {
    await page.goto(origin() + "/wallet/");
    await page.waitForFunction(() => !document.getElementById("ga-wallet-signed-out")?.classList.contains("d-none"), null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => document.getElementById("ga-wallet-root").classList.contains("d-none")));
    await page.goto(origin() + "/studio/?project=42");
    await page.waitForFunction(() => !document.getElementById("ga-studio-signed-out")?.classList.contains("d-none"), null, { timeout: 8000 });
  } finally { await context.close(); }
});

test("redirects: /models/publish/ and the old /models/?new=1 lead to /models/mine/ (query kept)", async () => {
  const { context, page } = await strictPage();
  try {
    // A signed-out visitor is then sent on from /models/mine/?new=1 to /connect/,
    // so check the navigation itself rather than where it ends.
    const seen = [];
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) seen.push(f.url()); });
    for (const from of ["/models/publish/?from=sketch&id=3", "/models/?new=1&from=sketch&id=3"]) {
      seen.length = 0;
      await page.goto(origin() + from);
      for (let i = 0; i < 80 && !seen.some((u) => u.endsWith("/models/mine/?new=1&from=sketch&id=3")); i++) await page.waitForTimeout(100);
      assert.ok(seen.some((u) => u.endsWith("/models/mine/?new=1&from=sketch&id=3")), JSON.stringify(seen));
    }
  } finally { await context.close(); }
});

test("/models/mine/: an artist sees their own systems and the form; signed out, a way to sign in", async () => {
  const model = { id: 1, slug: "s", title: "A system", description: "", kind: "code", provider: "mock", latest_price_tokens: null, run_count: 0, owner: { handle: "synthetic-maker" } };
  for (const signedIn of [true, false]) {
    const { context, page } = await strictPage(mockApi(signedIn ? { "/v1/me": maker, "/v1/models/mine": { status: 200, json: { models: [model] } } } : {}));
    try {
      await page.goto(origin() + "/models/mine/");
      await page.waitForSelector(signedIn ? "#ga-models-mine .ga-model-card" : '#ga-models-signin:not(.d-none) a[href="/connect/"]', { timeout: 8000 });
      assert.equal(await page.isVisible("#ga-models-mine-section"), signedIn);
      if (signedIn) assert.deepEqual(await page.$$eval(".ga-model-card", (c) => c.map((x) => [...x.querySelectorAll("a")].map((a) => a.textContent))), [["A system", "@synthetic-maker"]], "one card, with a link to the system and one to the artist");
      assert.equal(await page.isVisible("#ga-models-signin"), !signedIn);
      if (signedIn) { await page.goto(origin() + "/models/mine/?new=1"); await page.waitForSelector("#ga-nm-title", { state: "visible", timeout: 8000 }); }
    } finally { await context.close(); }
  }
});

test("/connect/ page script runs: session shown for a signed-in maker; Connect answers without a wallet", async () => {
  const { context, page } = await strictPage(mockApi({ "/v1/me": maker }));
  try {
    await page.goto(origin() + "/connect/");
    await page.waitForFunction(() => /Signed in as synthetic-maker/.test(document.getElementById("ga-connect-status")?.textContent || ""), null, { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => ["ga-logout-btn", "ga-connect-dashboard", "ga-connect-btn"].map((id) => document.getElementById(id).hidden)), [false, false, true]);
    assert.doesNotMatch(await page.innerText("main"), /[{}]|avatar_url/, "the session is not printed");
    assert.match(await page.innerText("main"), /Two separate sign-ins[\s\S]*Signing in to one does not sign you in to the other/i);
    assert.match(await page.innerText("main"), /Signing is free/);
  } finally { await context.close(); }
  const s = await strictPage();
  try {
    await s.page.goto(origin() + "/connect/");
    await s.page.waitForFunction(() => !!window.GAAuth, null, { timeout: 8000 });
    await s.page.click("#ga-connect-btn");
    await s.page.waitForFunction(() => !document.getElementById("ga-connect-status").hidden, null, { timeout: 8000 });
    const t = await s.page.textContent("#ga-connect-status");
    assert.match(t, /Waiting for your wallet|Sign-in failed\. No wallet was found/);
  } finally { await s.context.close(); }
});

test("/feed/ reads the API base without the inline mirror: requests go to the API host, never to /api on the site", async () => {
  const { context, page, log, siteLog } = await strictPage(mockApi({ "/v1/me": maker, "/v1/feed": { status: 200, json: { items: [], next_cursor: null } } }));
  try {
    await page.goto(origin() + "/feed/");
    await page.waitForFunction(() => !document.querySelector("#ga-feed-root .ga-feed-loading"), null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);
    assert.ok(log.some((r) => r.path === "/v1/feed" && r.origin === "https://api.generatedart.com"), "feed fetched from the API host");
    assert.equal(siteLog.filter((r) => r.path.startsWith("/api/")).length, 0);
  } finally { await context.close(); }
});
