// AS-01 (#396): `orders` in _data/ga_release.yml changes the sentence about ordering on every page, and no page has
// another one. Builds the site twice, with the flag off and on; no browser and no network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { ROOT } from "./lib/harness.mjs";

const run = promisify(execFile);
const copy = readFileSync(join(ROOT, "_data/ga_copy.yml"), "utf8");
const sentence = (state) => new RegExp(`^  ${state}:\\n    label: "[^"]+"\\n    sentence: "([^"]+)"`, "m").exec(copy)[1];
const CLOSED = sentence("closed"), OPEN = sentence("open");
/** Every page that speaks about ordering a print. */
const ROUTES = ["/", "/how/", "/make/", "/make/how/", "/objects/", "/objects/cloth/", "/objects/jewellery/", "/pieces/proof/", "/cart/",
  "/privacy/", "/privacy/health-data/"];
/** Screens that only the server's refusal opens: they say "closed" in both builds. */
const REFUSED = ["/checkout/", "/pieces/proof/"];
/** Older sentences, and ways to write a second one. */
const OTHER = [/ordering opens/i, /opens at launch/i, /printing (opens|is not open)/i, /the one thing you can order/i, /ordered online/i,
  /(nothing|can't|cannot)[^.<]{0,40} be bought today/i, /ordering a print opens/i];

const out = { off: mkdtempSync(join(tmpdir(), "ga-orders-off-")), on: mkdtempSync(join(tmpdir(), "ga-orders-on-")) };
const data = Object.fromEntries(["off", "on"].map((k) => [k, mkdtempSync(join(ROOT, `_ordering-test-${k}-`))])); // Jekyll reads data inside the source only
after(() => { for (const d of [...Object.values(out), ...Object.values(data)]) rmSync(d, { recursive: true, force: true }); });

before(async () => {
  await Promise.all(["off", "on"].map(async (k) => {
    cpSync(join(ROOT, "_data"), data[k], { recursive: true });
    const f = join(data[k], "ga_release.yml"), before = readFileSync(f, "utf8");
    const after = before.replace(/^orders: (true|false)/m, `orders: ${k === "on"}`);
    assert.match(after, new RegExp(`^orders: ${k === "on"}`, "m"));
    writeFileSync(f, after);
    writeFileSync(join(data[k], "config.yml"), `data_dir: ${relative(ROOT, data[k])}\n`);
    await run("bundle", ["exec", "jekyll", "build", "--disable-disk-cache", "--config", `_config.yml,${join(data[k], "config.yml")}`, "-d", out[k]], { cwd: ROOT, env: { ...process.env, JEKYLL_ENV: "production" } });
  }));
});

const html = (k, route) => readFileSync(join(out[k], route, "index.html"), "utf8");
const said = (k, route) => [...html(k, route).matchAll(/<span data-ordering>([^<]*)<\/span>/g)].map((m) => m[1]);
const pages = (dir, found = []) => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "assets" && n !== "docs") pages(p, found); } else if (n.endsWith(".html")) found.push(p);
  }
  return found;
};

test("one value changes the sentence on every page", () => {
  for (const route of ROUTES) {
    const refused = REFUSED.includes(route) ? 1 : 0;
    const off = said("off", route), on = said("on", route);
    assert.ok(off.length > refused, `${route} has the sentence`);
    assert.deepEqual([...new Set(off)], [CLOSED], `${route}, closed`);
    assert.deepEqual([on.filter((s) => s === OPEN).length, on.filter((s) => s === CLOSED).length], [off.length - refused, refused], `${route}, open`);
  }
  for (const route of REFUSED) for (const k of ["off", "on"]) assert.ok(said(k, route).includes(CLOSED), `${route}: a refusal by the server says closed`);
});

test("a page whose script says it gets the same words from the page", () => {
  for (const route of ["/account/", "/pieces/", "/pieces/view/", "/pieces/proof/"]) assert.ok(html("off", route).includes(`data-ordering-closed="${CLOSED}"`), route);
});

test("no page and no script says anything else about ordering", () => {
  const found = [];
  for (const k of ["off", "on"]) for (const f of pages(out[k])) for (const re of OTHER) if (re.test(readFileSync(f, "utf8"))) found.push(`${k} /${relative(out[k], f)}: ${re}`);
  for (const n of readdirSync(join(ROOT, "assets/js")).filter((n) => /^ga-.*\.js$/.test(n))) for (const re of OTHER) if (re.test(readFileSync(join(ROOT, "assets/js", n), "utf8"))) found.push(`${n}: ${re}`);
  assert.deepEqual(found, []);
});

test("with ordering on, nothing about an order is marked as not open", () => {
  for (const route of ["/", "/make/", "/privacy/", "/privacy/health-data/"]) {
    assert.ok(html("off", route).match(/not open yet/gi).length > (html("on", route).match(/not open yet/gi) ?? []).length, route);
  }
});
