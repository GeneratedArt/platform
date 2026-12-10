// REL-202 (#37): retired data-handling and capability phrases, and the four
// stage statements as single-source strings.
//
// Source scan: every *.html outside _site and vendored dirs, _data/*.yml and
// workers/api/client/**/*.ts. Set SITE_DIR=_site (the Jekyll CI job does) to
// also scan the built site and check what the build rendered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SKIP = new Set(["_site", "node_modules", ".git", ".jekyll-cache", "docs", "tests", "vendor", ".bundle"]);
const norm = (s) => s.toLowerCase().replace(/[   \s]+/g, " ").replace(/[‘’]/g, "'");

export const retired = () =>
  readFileSync(join(ROOT, "docs/release/retired-phrases.txt"), "utf8")
    .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

function walk(dir, keep, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) && dir === ROOT) continue;
    if (name === "node_modules") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

function sourceFiles() {
  const html = walk(ROOT, (p) => p.endsWith(".html"));
  const yml = readdirSync(join(ROOT, "_data")).filter((n) => n.endsWith(".yml")).map((n) => join(ROOT, "_data", n));
  const ts = walk(join(ROOT, "workers/api/client"), (p) => p.endsWith(".ts"));
  return [...html, ...yml, ...ts];
}

function hits(files, phrases, base) {
  const found = [];
  for (const f of files) {
    const text = norm(readFileSync(f, "utf8"));
    for (const ph of phrases) if (text.includes(norm(ph))) found.push(`${relative(base, f)}: “${ph}”`);
  }
  return found;
}

export function stageStatements() {
  const src = readFileSync(join(ROOT, "_data/ga_copy.yml"), "utf8");
  const out = {};
  for (const m of src.matchAll(/^  (before_keep|connect|at_keep|at_order): "([^"]+)"$/gm)) out[m[1]] = m[2];
  return { src, out };
}

test("the retired list holds the phrases the issue names", () => {
  const list = retired().map(norm);
  for (const must of ["never uploaded", "never leaves your device", "what reaches us is a one-way number", "our models encode", "true scale", "no certificate found", "vat included"]) {
    assert.ok(list.includes(must), must);
  }
});

test("no retired phrase in page sources, _data or client code", () => {
  assert.deepEqual(hits(sourceFiles(), retired(), ROOT), []);
});

test("each stage statement is in _data/ga_copy.yml exactly once, and not copied into client code", () => {
  const { src, out } = stageStatements();
  assert.deepEqual(Object.keys(out).sort(), ["at_keep", "at_order", "before_keep", "connect"]);
  assert.equal(out.before_keep, "Your data stays in this browser. Nothing derived from it has been sent to us.");
  assert.equal(out.connect, "We ask for read access to one window. Your browser reads it directly; we do not store a token or the data.");
  assert.equal(out.at_keep, "Keeping stores a recipe: up to 600 unitless points that redraw this image. No times, no units, no device name. You can delete it at any time.");
  assert.equal(out.at_order, "The print partner receives the image file, the print size, your name and delivery address. Nothing else.");
  const client = walk(join(ROOT, "workers/api/client"), (p) => p.endsWith(".ts")).map((f) => readFileSync(f, "utf8")).join("\n");
  for (const [k, v] of Object.entries(out)) {
    assert.equal(src.split(v).length - 1, 1, `${k} once in ga_copy.yml`);
    // No sentence of a statement may be hard-coded in client code.
    for (const sentence of v.split(/(?<=\.)\s+/)) assert.ok(!client.includes(sentence), `${k} sentence copied into client code: ${sentence}`);
  }
});

test("data map: every not_open row states it, and no row says nowhere or never", () => {
  const src = readFileSync(join(ROOT, "_data/ga_data_map.yml"), "utf8");
  const rows = src.split(/\n  - /).slice(1);
  assert.ok(rows.length >= 8);
  for (const r of rows) {
    assert.match(r, /status: (live|not_open)\b/);
    assert.doesNotMatch(r.toLowerCase(), /\bnowhere\b|\bnever\b/);
  }
});

const SITE = process.env.SITE_DIR ? resolve(ROOT, process.env.SITE_DIR) : null;
const built = SITE && existsSync(join(SITE, "index.html"));

test("built site: no retired phrase in any page", { skip: !built && "SITE_DIR not set or not built" }, () => {
  const pages = walk(SITE, (p) => p.endsWith(".html"));
  assert.ok(pages.length > 20);
  assert.deepEqual(hits(pages, retired(), SITE), []);
});

test("built site: /make/ exposes the stage statements byte-equal to ga_copy.yml", { skip: !built && "SITE_DIR not set or not built" }, () => {
  const html = readFileSync(join(SITE, "make/index.html"), "utf8");
  const { out } = stageStatements();
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const attr = (name) => unesc((html.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] || "");
  assert.equal(attr("data-copy-before-keep"), out.before_keep);
  assert.equal(attr("data-copy-connect"), out.connect);
  assert.equal(attr("data-copy-at-keep"), out.at_keep);
  assert.equal(attr("data-copy-at-order"), out.at_order);
  assert.doesNotMatch(html, /Apple Health|Google Fit/);
});

test("built site: /privacy/health-data/ exists with a policy version, linked from the footer and the homepage", { skip: !built && "SITE_DIR not set or not built" }, () => {
  const page = readFileSync(join(SITE, "privacy/health-data/index.html"), "utf8");
  assert.match(page, /<main[^>]*data-policy-version="[^"]+"/);
  assert.match(page, /Draft · not approved/);
  const home = readFileSync(join(SITE, "index.html"), "utf8");
  assert.match(home, /href="\/privacy\/health-data\/"/);
  for (const p of walk(SITE, (f) => f.endsWith(".html"))) {
    const h = readFileSync(p, "utf8");
    if (!h.includes('class="ga-footer') && !h.includes("ga-foot")) continue;
    assert.match(h, /href="\/privacy\/health-data\/"/, relative(SITE, p));
  }
});

test("built site: /privacy/ renders Not open yet for each not_open row", { skip: !built && "SITE_DIR not set or not built" }, () => {
  const html = readFileSync(join(SITE, "privacy/index.html"), "utf8");
  const rows = [...html.matchAll(/<div class="go-held" data-status="(live|not_open)">([\s\S]*?)<\/div>\s*<span/g)];
  assert.ok(rows.length >= 8);
  for (const [, status, body] of rows) {
    if (status === "not_open") assert.match(body, /Not open yet/);
    assert.doesNotMatch(body.toLowerCase(), /\bnowhere\b|\bnever\b/);
  }
});

// REL-508 (#86): /verify/ is the lookup on S07's registry (#219). The old
// example rows and the "anyone with the ID can verify" sentence are gone; the
// example carries title, edition, print specification and order month only.
const verifyChecks = (html, where) => {
  for (const row of ["Number", "Window", "Rendered by", "Artwork", "Token", "Made by", "Object"]) assert.doesNotMatch(html, new RegExp(`<span>${row}</span>`), `${where}: row ${row}`);
  assert.doesNotMatch(html, /go-cert-row|content address/i, where);
  assert.doesNotMatch(html, /anyone with (the|a) certificate (id|number) can verify/i, where);
  assert.doesNotMatch(html, /\son[a-z]+=/i, `${where}: inline handler`);
  assert.doesNotMatch(html, /<input[^>]*\sname=/i, `${where}: a named field would put the number in a URL without JavaScript`);
  assert.match(html, /<form id="ga-vf-form"[^>]*novalidate/, where);
  assert.match(html, /Check certificate/, where);
  const ex = html.slice(html.indexOf('id="ga-vf-example"'));
  const dts = [...ex.slice(0, ex.indexOf("</section>")).matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]);
  assert.deepEqual(dts, ["edition", "print", "size", "paper", "order month"], `${where}: example rows`);
  assert.match(ex, /data-label="Example · not a certificate"/, where);
  assert.doesNotMatch(html, /\bValid\b|is valid\b/, `${where}: no validity claim before a lookup`);
};
test("/verify/ source: retired example rows gone, no inline handler, example limited to the allowed fields", () => {
  verifyChecks(readFileSync(join(ROOT, "verify/index.html"), "utf8"), "verify/index.html");
  assert.match(readFileSync(join(ROOT, "_layouts/ga.html"), "utf8"), /id="ga-status"[^>]*role="status"[^>]*aria-live="polite"/, "the layout's live region");
});
test("built site: /verify/ has the lookup form and the bundle, and the same checks hold", { skip: !built && "SITE_DIR not set or not built" }, () => {
  const html = readFileSync(join(SITE, "verify/index.html"), "utf8");
  verifyChecks(html, "_site/verify/index.html");
  assert.match(html, /src="\/assets\/js\/ga-verify\.js"/);
});
