// REL-607b (#98): every built page works with its policy enforced. The site is
// served with SITE_CSP_MODE=enforce whatever _site/_headers says, because
// production starts in report-only. Synthetic data; all network mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { renderHeaders } from "../../scripts/render-headers.mjs";
import { headersFor, launch, mockApi, openPage, parseHeaders, serveSite, settle, PROD_HOST, ROOT, SITE_DIR } from "./lib/harness.mjs";

const API = "https://api.generatedart.com";
const RPC = "https://sepolia.base.org";
const headers = renderHeaders({ SITE_CSP_MODE: "enforce" });
const rules = parseHeaders(headers);
const csp = (path) => Object.fromEntries((headersFor(rules, path)["content-security-policy"] || "").split(/;\s*/).map((d) => { const [k, ...v] = d.split(" "); return [k, v]; }));

let browser, site;
before(async () => { site = await serveSite(SITE_DIR, { headers }); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

const ADDRESS = "0x00000000000000000000000000000000000000A1";
const TX = "0x" + "ab".repeat(32);
const CID = "bafysynthetic";
const user = { id: 7, address: ADDRESS, handle: "synthetic-maker", display_name: "Synthetic maker", bio: null, avatar_url: "https://images.example/avatar.png", created_at: 1 };
const project = { id: 42, owner_id: 7, slug: "synthetic", title: "Synthetic sketch", description: null, engine: "p5", license: "CC-BY-4.0", status: "active", repo_url: null, repo_full: null, cover_url: "https://images.example/cover.png", created_at: 1, updated_at: 1, contract_address: ADDRESS, frozen_cid: CID, deploy_tx_hash: null, chain_id: 84532 };
const ok = (json) => ({ status: 200, json });

/** Page with violations of every frame collected, and an injected mock wallet when asked. */
async function open(routes = {}, { wallet = false } = {}) {
  const h = await openPage(browser, { siteOrigin: origin(), api: mockApi(routes) });
  h.rpcCalls = [];
  await h.context.route(`${RPC}/**`, (route) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const { id, method } = route.request().postDataJSON();
    h.rpcCalls.push(method);
    return route.fulfill({ headers: cors, json: { jsonrpc: "2.0", id, result: method === "eth_blockNumber" ? "0x2" : method === "eth_getTransactionReceipt" ? RECEIPT : null } });
  });
  const violations = [];
  await h.context.exposeBinding("__violation", (_s, v) => { violations.push(v); });
  await h.context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => window.__violation(`${location.pathname} ${e.effectiveDirective} ${e.blockedURI}`));
  });
  if (wallet) await h.context.addInitScript(({ address, tx, receipt }) => {
    window.__calls = [];
    window.ethereum = { request: async ({ method }) => {
      window.__calls.push(method);
      if (method === "eth_requestAccounts") return [address];
      if (method === "eth_chainId") return "0x14a34";
      if (method === "eth_estimateGas") return "0x5208";
      if (method === "eth_sendTransaction") return tx;
      // Not mined at the first read, as on a real chain.
      if (method === "eth_getTransactionReceipt") return window.__calls.filter((m) => m === method).length > 1 ? receipt : null;
      return null;
    } };
  }, { address: ADDRESS, tx: TX, receipt: RECEIPT });
  return { ...h, violations };
}
const RECEIPT = { transactionHash: TX, status: "0x1", blockNumber: "0x1", blockHash: TX, transactionIndex: "0x0", from: ADDRESS, to: ADDRESS, contractAddress: null, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", logs: [], logsBloom: "0x", type: "0x2" };

function routesOf(dir = SITE_DIR, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "assets") routesOf(p, out); } else if (n === "index.html") out.push(("/" + relative(SITE_DIR, dir) + "/").replace("//", "/"));
  }
  return out;
}

test("each route class gets its own policy", () => {
  for (const p of ["/", "/explore/", "/dashboard/", "/studio/", "/wallet/", "/404-anything/"]) {
    const d = csp(p);
    assert.deepEqual(d["script-src"], ["'self'"], p);
    assert.deepEqual(d["frame-ancestors"], ["'none'"], p);
    assert.deepEqual(d["connect-src"], ["'self'", API], p);
    const h = headersFor(rules, p);
    assert.equal(h["referrer-policy"], "strict-origin-when-cross-origin", p);
    assert.equal(h["x-content-type-options"], "nosniff", p);
    assert.match(h["permissions-policy"], /camera=\(\).*geolocation=\(\).*payment=\(\)/, p);
  }
  assert.deepEqual(csp("/mint/")["connect-src"], ["'self'", API, RPC]);
  assert.deepEqual(csp("/embed/view/")["frame-ancestors"], ["*"]);
  assert.deepEqual(csp("/studio/preview/")["frame-ancestors"], ["'self'"]);
  // Consumer pages keep exactly their own policy and no-referrer.
  assert.deepEqual(csp("/pieces/")["default-src"], ["'none'"]);
  assert.equal(headersFor(rules, "/pieces/")["referrer-policy"], "no-referrer");
});

test("the RPC origin in the policy is the one the API is configured with", () => {
  const toml = readFileSync(join(ROOT, "workers/api/wrangler.toml"), "utf8");
  const used = [...toml.matchAll(/^GA_RPC_URL\s*=\s*"([^"]+)"/gm)].map((m) => new URL(m[1]).origin);
  assert.ok(used.length > 0);
  assert.deepEqual([...new Set(used)], [RPC]);
});

test("report-only by default outside the consumer pages; a bad value or origin is refused", () => {
  const h = (p, env) => Object.keys(headersFor(parseHeaders(renderHeaders(env)), p)).filter((k) => k.startsWith("content-security"));
  assert.deepEqual(h("/explore/", {}), ["content-security-policy-report-only"]);
  assert.deepEqual(h("/mint/", {}), ["content-security-policy-report-only"]);
  assert.deepEqual(h("/make/", {}), ["content-security-policy"]);
  assert.deepEqual(h("/make/", { CSP_MODE: "report-only", SITE_CSP_MODE: "enforce" }), ["content-security-policy-report-only"]);
  assert.throws(() => renderHeaders({ SITE_CSP_MODE: "off" }), /SITE_CSP_MODE/);
  assert.throws(() => renderHeaders({ API_ORIGIN: "https://x.example; script-src *" }), /API_ORIGIN/);
  // Staging: noindex joins the same `/*` rule; a second `/*` rule would replace the policy.
  const staging = renderHeaders({ SITE_NOINDEX: "1" });
  assert.equal(staging.match(/^\/\*$/gm).length, 1);
  assert.equal(headersFor(parseHeaders(staging), "/explore/")["x-robots-tag"], "noindex, nofollow");
});

const PAGES = routesOf();
const GROUPS = 4;
for (let g = 0; g < GROUPS; g++) {
  test(`every built page loads without a violation, signed in as a maker (${g + 1} of ${GROUPS})`, { timeout: 90_000 }, async () => {
    const { context, page, violations } = await open({ "GET /v1/me": ok({ user }), [`GET /v1/users/${user.handle}`]: ok({ user, projects: [project] }) }, { wallet: true });
    const errors = [];
    page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
    for (const p of PAGES.filter((_, i) => i % GROUPS === g)) { await page.goto(origin() + p); await settle(page, 250); }
    assert.ok(PAGES.length > 55, `found ${PAGES.length} pages`);
    assert.deepEqual(violations, []);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test("on /explore/ an injected inline script and a script from another host are blocked, each with a violation", async () => {
  const { context, page, violations } = await open();
  await page.goto(origin() + "/explore/");
  await settle(page);
  await page.evaluate(() => {
    const a = document.createElement("script"); a.textContent = "window.__ran = 1"; document.body.append(a);
    const b = document.createElement("script"); b.src = "https://example.com/x.js"; document.body.append(b);
  });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__ran), undefined);
  assert.deepEqual(violations, ["/explore/ script-src-elem inline", "/explore/ script-src-elem https://example.com/x.js"]);
  await context.close();
});

test("/embed/view/ can be framed by another site and shows the frozen work; /dashboard/ cannot", async () => {
  const routes = { "GET /v1/projects/42/frozen": ok({ active: { cid: CID, gateways: { w3s: `https://${CID}.ipfs.w3s.link/`, pinata: null } } }) };
  const { context, page, violations, log } = await open(routes);
  // A page on another origin, from a real local server: Chrome does not let a mocked public page frame a local one.
  const other = createServer((_q, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<iframe name="embed" src="${origin()}/embed/view/?id=42&seed=1"></iframe><iframe name="dash" src="${origin()}/dashboard/"></iframe>`));
  await new Promise((done) => other.listen(0, "127.0.0.1", done));
  const parent = `http://127.0.0.1:${other.address().port}`;
  await context.route(`${parent}/**`, (r) => r.continue());
  const refused = [];
  page.on("console", (m) => { if (/frame-ancestors/.test(m.text())) refused.push(m.text()); });
  await page.goto(parent + "/");
  await page.frameLocator('iframe[name="embed"]').locator("[data-embed-stage] iframe").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(300);
  assert.ok(log.some((r) => r.origin === `https://${CID}.ipfs.w3s.link`), "the gateway frame is requested");
  assert.deepEqual(violations.filter((v) => v.startsWith("/embed/")), []);
  assert.equal(refused.length, 1, "only the dashboard is refused");
  assert.match(refused[0], /frame-ancestors 'none'/);
  await context.close();
  await new Promise((done) => other.close(done));
});

test("/studio/preview/ still runs a sketch inside the sandboxed frame", async () => {
  const { context, page, violations } = await open();
  // A stand-in for p5 from the CDN: global mode with a canvas, enough to run the page's starter sketch.
  await context.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ contentType: "text/javascript", body: `
    window.p5 = function () { window.setup && window.setup(); document.body.dataset.ran = String(window.__setups = (window.__setups || 0) + 1); };
    window.p5.prototype.remove = function () {};
    window.createCanvas = function (w, h) { var c = document.createElement("canvas"); c.width = w; c.height = h; document.body.appendChild(c); return c; };` }));
  await page.goto(origin() + "/sandbox/");
  const frame = page.frameLocator("iframe[data-preview]");
  await frame.locator("body[data-ran] canvas").waitFor({ state: "attached", timeout: 10_000 });
  assert.deepEqual(violations, []);
  // The policy of the page's own <meta> tag and of the header agree, so the header adds only who may frame it.
  const { "frame-ancestors": _f, ...header } = csp("/studio/preview/");
  assert.deepEqual(header["script-src"], ["'self'", "https://cdn.jsdelivr.net", "'unsafe-inline'", "'unsafe-eval'"]);
  assert.deepEqual(header["connect-src"], ["'none'"]);
  await context.close();
});

test("/wallet/: a pack purchase is confirmed through the wallet, then sent to the API", async () => {
  const pack = { id: 1, slug: "small", title: "Small", tokens: 100, price_wei: "1000000000000000" };
  const { context, page, violations, log } = await open({
    "GET /v1/me": ok({ user }), "GET /v1/tokens/account": ok({ balance: 5, lifetime_purchased: 0, lifetime_spent: 0, lifetime_earned: 0 }),
    "GET /v1/tokens/packs": ok({ packs: [pack], purchase_configured: true, chain_id: 84532, treasury_address: ADDRESS }),
    "GET /v1/tokens/ledger": ok({ entries: [], next_before: null }),
  }, { wallet: true });
  await page.goto(origin() + "/wallet/");
  await page.locator('.ga-buy-btn[data-pack-id="1"]').click();
  await page.locator("#ga-wallet-feedback", { hasText: "Purchased 100 tokens." }).waitFor({ timeout: 15_000 });
  const confirm = log.filter((r) => r.path === "/v1/tokens/purchase/confirm");
  assert.equal(confirm.length, 1);
  assert.deepEqual(JSON.parse(confirm[0].body), { pack_id: 1, tx_hash: TX });
  assert.ok((await page.evaluate(() => window.__calls)).filter((m) => m === "eth_getTransactionReceipt").length >= 2, "waited for the receipt");
  assert.deepEqual([...new Set(log.map((r) => r.origin))], [API]);
  assert.deepEqual(violations, []);
  await context.close();
});

test("/mint/: connect, prepare, read the receipt from the chain RPC and confirm", async () => {
  const { context, page, violations, log, rpcCalls } = await open({
    "GET /v1/me": ok({ user }), "GET /v1/projects/42": ok({ project, owner: user }),
    "GET /v1/projects/42/mint/state": ok({ cid_locked: true, total_minted: "0", max_supply: "10" }),
    "POST /v1/projects/42/mint/prepare": ok({ phase: "mint", chain: { id: 84532, rpcUrl: RPC }, to: ADDRESS, data: "0x", value: "0x0", meta: {} }),
  }, { wallet: true });
  await page.goto(origin() + "/mint/?id=42");
  await page.locator("[data-ga-connect]").click();
  await page.locator("[data-ga-mint]:not(.d-none)").click();
  // The page reloads the project after the confirm call, which clears its own success message.
  await page.waitForResponse((r) => r.url().endsWith("/v1/projects/42/mint/confirm-mint"), { timeout: 15_000 });
  assert.ok(rpcCalls.includes("eth_getTransactionReceipt"), "the receipt came from the RPC");
  assert.ok(log.some((r) => r.path === "/v1/projects/42/mint/confirm-mint"));
  assert.ok(log.some((r) => r.origin === `https://${CID}.ipfs.dweb.link`), "the preview frame is requested");
  assert.deepEqual(violations, []);
  await context.close();
});

test("a gallery whose map image fails shows the text link, without an inline handler", async () => {
  const gallery = { id: 1, slug: "synthetic", title: "Synthetic show", description: null, body_md: null, cover_url: null, location: "Example City", lat: 1, lon: 2, starts_at: null, ends_at: null, curator: user, projects: [], created_at: 1, updated_at: 1 };
  const { context, page, violations } = await open({ "GET /v1/galleries/synthetic": ok({ gallery, ...gallery }) });
  await page.goto(origin() + "/galleries/show/?slug=synthetic");
  // The mock answers the image request with JSON, so the image fails to decode.
  await page.locator(".ga-gallery-map.ga-gallery-map-fallback", { hasText: "View on OpenStreetMap" }).waitFor({ timeout: 10_000 });
  assert.deepEqual(violations, []);
  await context.close();
});
