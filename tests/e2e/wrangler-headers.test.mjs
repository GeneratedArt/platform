// REL-607a/b (#39, #98) and REL-601 (#95): the built site served by the real
// Workers assets layer (`wrangler dev --local`, root wrangler.toml), not by
// the test server. Checks that `_site/_headers` is what the hosting layer
// actually sends, that the 404 fallback answers with status 404, and that
// every internal link in the built pages resolves through it.
//
// This is implementation evidence on a local runtime. It says nothing about
// what production serves today; that is rollout evidence, recorded apart.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createServer } from "node:net";
import { ROOT, SITE_DIR, headersFor, parseHeaders } from "./lib/harness.mjs";

const WRANGLER = join(ROOT, "workers/api/node_modules/.bin/wrangler");
const skip = !existsSync(WRANGLER) ? "wrangler is not installed (npm ci in workers/api)" : !existsSync(join(SITE_DIR, "_headers")) ? "_site/_headers missing: run scripts/cf-build.sh" : false;

let proc, base, log = "";
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

before(async () => {
  if (skip) return;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(WRANGLER, ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--show-interactive-dev-session=false"], {
    cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => { log += d; });
  proc.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(base + "/"); if (r.status) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler dev did not start:\n" + log.slice(-2000));
});
after(() => { proc?.kill("SIGTERM"); });

function builtPages(dir = SITE_DIR, out = []) {
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (statSync(f).isDirectory()) builtPages(f, out);
    else if (name === "index.html") out.push("/" + relative(SITE_DIR, dir).split("\\").join("/") + (dir === SITE_DIR ? "" : "/"));
  }
  return out.map((p) => p.replace(/^\/\/$/, "/"));
}
const rules = skip ? [] : parseHeaders(readFileSync(join(SITE_DIR, "_headers"), "utf8"));
const expected = (path) => headersFor(rules, path);
const CSP_NAMES = ["content-security-policy", "content-security-policy-report-only"];
const get = (p, init) => fetch(base + p, { redirect: "manual", ...init });

test("every built page is served with exactly the headers _site/_headers gives its path", { skip }, async () => {
  const pages = builtPages();
  assert.ok(pages.length > 40, `found ${pages.length} pages`);
  let withCsp = 0;
  for (const p of pages) {
    let r = await get(p);
    if (p.includes("@")) {
      // The assets layer redirects /@handle/ to its percent-encoded form
      // once (/%40handle/), which then serves the page. Pages and scripts that
      // read location.pathname see the encoded form.
      assert.equal(r.status, 307, p);
      assert.equal(new URL(r.headers.get("location"), base).pathname, p.replaceAll("@", "%40"));
      r = await get(p.replaceAll("@", "%40"));
    }
    assert.equal(r.status, 200, p);
    const want = expected(p);
    for (const [k, v] of Object.entries(want)) assert.equal(r.headers.get(k), v, `${p} ${k}`);
    // One policy per page: a value inherited from `/*` would come joined to it, or under the other name.
    assert.deepEqual(CSP_NAMES.filter((n) => r.headers.has(n)), CSP_NAMES.filter((n) => n in want), `${p} policy headers`);
    assert.equal(CSP_NAMES.filter((n) => n in want).length, 1, `${p} has one policy`);
    assert.doesNotMatch(r.headers.get(CSP_NAMES.find((n) => n in want)), /, default-src/, `${p} policy is not joined with another`);
    if ("content-security-policy" in want) withCsp++;
    await r.arrayBuffer();
  }
  // /make/, /make/how/ and /orders/ at least; /account/, /pieces/ and
  // /checkout/ join as their pages are built.
  assert.ok(withCsp >= 3, `consumer pages with a CSP: ${withCsp}`);
});

test("consumer CSP as served: script-src 'self' only, no inline script, frames refused, reports to the API", { skip }, async () => {
  for (const p of ["/make/", "/orders/"]) {
    const csp = (await get(p)).headers.get("content-security-policy") || "";
    const d = Object.fromEntries(csp.split(/;\s*/).map((x) => { const [k, ...v] = x.split(/\s+/); return [k, v]; }));
    assert.deepEqual(d["script-src"], ["'self'"], p);
    assert.deepEqual(d["frame-ancestors"], ["'none'"], p);
    assert.deepEqual(d["object-src"], ["'none'"], p);
    assert.ok(!csp.includes("'unsafe-eval'"), p);
    assert.match(csp, /report-uri https:\/\/api\.generatedart\.com\/v1\/internal\/csp-report/);
  }
});

test("slashless paths redirect to the slash form, keeping the query", { skip }, async () => {
  const r = await get("/make?from=test");
  assert.ok([301, 307, 308].includes(r.status), String(r.status));
  assert.match(r.headers.get("location"), /^\/make\/\?from=test$/);
});

test("an unknown /@handle/ reaches the 404 page only in its encoded form", { skip }, async () => {
  const r = await get("/@synthetic-handle/");
  assert.equal(r.status, 307);
  assert.equal(new URL(r.headers.get("location"), base).pathname, "/%40synthetic-handle/");
  const f = await get("/%40synthetic-handle/");
  assert.equal(f.status, 404);
  assert.match(await f.text(), /id="ga-404-default"/);
});

test("404 fallback: pretty paths answer 404 with the fallback page; unknown paths too", { skip }, async () => {
  for (const p of ["/p/123/", "/galleries/synthetic-slug/", "/briefs/9/", "/mint/4/", "/no-such-page/"]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.match(await r.text(), /id="ga-404-default"/, p);
  }
});

test("every internal link in the built pages resolves through the assets layer", { skip }, async () => {
  const allow = new Set(readFileSync(join(ROOT, "scripts/link_crawl.allow.txt"), "utf8").split("\n").map((l) => l.split("#")[0].trim()).filter(Boolean));
  const links = new Set();
  for (const p of builtPages()) {
    const html = readFileSync(join(SITE_DIR, p, "index.html"), "utf8");
    for (const m of html.matchAll(/\shref="(\/[^"#]*)/g)) if (!m[1].startsWith("//")) links.add(m[1].replace(/&amp;/g, "&"));
  }
  const bad = [];
  for (const l of links) {
    let r = await get(l);
    let hops = 0;
    while ([301, 302, 307, 308].includes(r.status) && hops++ < 3) r = await get(new URL(r.headers.get("location"), base + l).pathname + new URL(r.headers.get("location"), base + l).search);
    await r.arrayBuffer();
    if (r.status !== 200 && !allow.has(new URL(l, base).pathname)) bad.push(`${l} → ${r.status}`);
  }
  assert.ok(links.size > 50, `links: ${links.size}`);
  assert.deepEqual(bad, []);
});
