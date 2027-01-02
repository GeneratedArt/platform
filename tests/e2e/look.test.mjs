// AS-02 (#397): names, menus and shared colours. The built site is searched for
// words the owner ruled out and for colours outside the shared tokens; both
// menus are read from the pages and measured in the header at many widths.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { launch, mockApi, openPage, serveSite, settle, PROD_HOST, SITE_DIR } from "./lib/harness.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const walk = (dir, ext) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p, ext) : p.endsWith(ext) ? [p] : []; });
// Standalone pages that do not load the site's styles: the drawing reference,
// the sandboxed preview frame and the file inspector for developers.
const ALONE = /^(engine\/ref|studio\/preview|tools)\//;
const pages = () => walk(SITE_DIR, ".html").map((p) => [relative(SITE_DIR, p), readFileSync(p, "utf8")]).filter(([p]) => !ALONE.test(p));

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

// ── Words ───────────────────────────────────────────────────────────────

/** What a person reads or hears: text, and the attributes that are spoken or shown. */
const words = (html) => {
  const body = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/g, " ");
  const spoken = [...body.matchAll(/(?:aria-label|placeholder|alt|title|data-label|data-copy-[\w-]+)="([^"]*)"/g)].map((m) => m[1]);
  const meta = [...body.matchAll(/<meta [^>]*name="(?:description|twitter:[a-z]+)"[^>]*content="([^"]*)"/g)].map((m) => m[1]).filter((s) => !s.startsWith("/"));
  return [...spoken, ...meta, body.replace(/<[^>]+>/g, " ")].join(" ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");
};
const RULED_OUT = /\b(catalogue|limited edition|one of one|1 of 1|sellers|marketplace|For makers|Maker sign-in|AI art models?|our models)\b|\b(the|this|our) store\b/gi;
// "Model" stays only as a technical term, in the artists' forms.
const TECHNICAL = /(base|code|image|provider|Base|Code|Image|Provider)[ -][Mm]odels?\b|model-provider|prompt template|Model \/ LoRA|model \+|Several models chained/;

test("no page says a word the owner ruled out; model is only a technical term", () => {
  const bad = [];
  for (const [p, html] of pages()) {
    const text = words(html);
    // The sale terms are policy text: a new wording needs a new version and the owner (commerce data check).
    for (const m of text.matchAll(RULED_OUT)) if (!(p === "terms/index.html" && m[0] === "catalogue")) bad.push(`${p}: ${text.slice(Math.max(0, m.index - 40), m.index + 40)}`);
    for (const m of text.matchAll(/\bmodels?\b/gi)) { const at = text.slice(Math.max(0, m.index - 12), m.index + 18); if (!TECHNICAL.test(at)) bad.push(`${p}: ${at}`); }
  }
  assert.deepEqual(bad, []);
});

test("text written by scripts says Artist System, not model or catalogue", () => {
  const dir = join(ROOT, "workers/api/client"), bad = [];
  for (const f of walk(dir, ".ts")) readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (const m of line.replace(/\$\{[^}]*\}/g, "").matchAll(/>([^<>`"]*\b(?:models?|makers?|catalogue|1 of 1|open edition)\b[^<>`"]*)</gi)) if (!TECHNICAL.test(m[1])) bad.push(`${relative(dir, f)}:${i + 1}: ${m[1].trim()}`);
  });
  assert.deepEqual(bad, []);
});

// ── Colours ─────────────────────────────────────────────────────────────

const COLOUR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgb|hsl)a?\(\s*[\d.]/gi;
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

test("colour values stand only in the two token blocks; no page or page style has its own", () => {
  const bad = [], css = join(ROOT, "assets/css");
  for (const f of readdirSync(css).filter((f) => /^(brand|ga-.*)\.css$/.test(f))) {
    let s = noComments(readFileSync(join(css, f), "utf8"));
    if (f === "brand.css" || f === "ga-ui.css") s = s.replace(/:root \{[\s\S]*?\n\}/, "");
    for (const m of s.matchAll(COLOUR)) bad.push(`${f}: ${m[0]}`);
  }
  for (const [p, html] of pages()) {
    const own = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => noComments(m[1])).concat([...html.matchAll(/\s(?:style|fill|stroke)="([^"]*)"/g)].map((m) => m[1]));
    for (const s of own) for (const m of s.matchAll(COLOUR)) bad.push(`${p}: ${m[0]}`);
  }
  assert.deepEqual(bad, []);
});

test("client code holds no copy of an interface colour; the drawings keep their own fixed ones", () => {
  const dir = join(ROOT, "workers/api/client");
  const brand = readFileSync(join(ROOT, "assets/css/brand.css"), "utf8"), tokens = [...brand.matchAll(/--ga-[\w-]+:\s*(#[0-9A-F]{6})/gi)].map((m) => m[1].toLowerCase()).filter((c) => c !== "#ffffff");
  const old = ["#fafaf7", "#0a0a0a", "#e63946", "rgba(10,10,10", "rgba(230,57,70"], bad = [];
  for (const f of walk(dir, ".ts")) {
    const name = relative(dir, f);
    if (/^(art|engine)\/|^engine-ref\.ts$/.test(name)) continue;
    const s = readFileSync(f, "utf8").toLowerCase().replace(/,\s+/g, ",");
    for (const c of [...tokens, ...old]) if (s.includes(c)) bad.push(`${name}: ${c}`);
  }
  assert.deepEqual(bad, []);
});

// ── Menus ───────────────────────────────────────────────────────────────

const BUYERS = [["Make", "/make/"], ["Artist Systems", "/models/"], ["Editions", "/explore/"], ["For artists", "/how/#for-artists"]];
const ARTISTS = [["Overview", "/dashboard/"], ["My systems", "/models/mine/"], ["Studio", "/dashboard/projects/"], ["Releases", "/models/publish/"], ["Earnings", "/wallet/"], ["Settings", "/dashboard/profile/"]];
const built = (p) => readFileSync(join(SITE_DIR, p, "index.html"), "utf8");
const navs = (html) => [...html.matchAll(/<nav class="ga-(?:nav|wrap)"[^>]*aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/nav>/g)].map((m) => ({ name: m[1], links: [...m[2].matchAll(/<a (?:class="[^"]*" )?href="([^"]*)"([^>]*)>([^<]*)</g)].map((a) => ({ label: a[3], href: a[1], current: a[2].includes("aria-current") })) }));

test("buyers' and shared pages have the buyers' menu, artists' pages the artists'; one entry at most is marked", () => {
  for (const [p, want, name, current] of [
    ["make", BUYERS, "Main", "Make"], ["models", BUYERS, "Main", "Artist Systems"], ["models/detail", BUYERS, "Main", "Artist Systems"], ["explore", BUYERS, "Main", "Editions"],
    ["checkout", BUYERS, "Main"], ["account", BUYERS, "Main"], ["moments", BUYERS, "Main"], ["privacy", BUYERS, "Main"], ["how", BUYERS, "Main"],
    ["dashboard", ARTISTS, "Artists", "Overview"], ["models/mine", ARTISTS, "Artists", "My systems"], ["models/new", ARTISTS, "Artists", "My systems"], ["dashboard/projects", ARTISTS, "Artists", "Studio"],
    ["studio", ARTISTS, "Artists", "Studio"], ["models/publish", ARTISTS, "Artists", "Releases"], ["wallet", ARTISTS, "Artists", "Earnings"], ["dashboard/profile", ARTISTS, "Artists", "Settings"],
  ]) {
    const html = built(p);
    if (!html.includes("data-ga-header")) continue;
    const [wide, drawer] = navs(html);
    assert.equal(wide.name, name, p);
    assert.deepEqual(wide.links.map((l) => [l.label, l.href]), want, p);
    assert.deepEqual(drawer.links.slice(0, want.length).map((l) => [l.label, l.href]), want, `${p}, small screens`);
    for (const n of [wide, drawer]) assert.deepEqual(n.links.filter((l) => l.current).map((l) => l.label), current ? [current] : [], `${p} ${n.name}`);
  }
  assert.deepEqual([...built("").match(/<nav class="gl-chip gl-hudnav"[\s\S]*?<\/nav>/)[0].matchAll(/<a href="([^"]*)">([^<]*)</g)].map((m) => [m[2], m[1]]), [...BUYERS, ["Account", "/account/"]], "Home");
  assert.match(built("how"), /id="for-artists"/);
});

const member = { status: 200, json: { account: { id: "acc_synthetic", kind: "member" }, session: { expires_at: "2028-01-01T00:00:00Z" }, has_email: true } };
const artist = { status: 200, json: { user: { id: 7, address: "0x0", handle: "synthetic-artist-name", bio: null, avatar_url: null } } };
for (const [path, name, routes] of [["/make/", "signed out", {}], ["/make/", "member", { "GET /v1/session": member }], ["/explore/", "artist", { "GET /v1/me": artist }], ["/dashboard/", "signed out", {}], ["/dashboard/", "artist", { "GET /v1/me": artist }]]) {
  test(`header on ${path}, ${name}: one row, nothing covered, every control 44 px, from 320 to 1440`, async () => {
    const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 1440, height: 800 }, api: mockApi(routes) });
    await page.goto(`http://${PROD_HOST}:${site.port}${path}`);
    await settle(page, 400);
    for (const width of [320, 390, 420, 421, 600, 601, 700, 701, 768, 1020, 1021, 1120, 1121, 1180, 1181, 1320, 1321, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const faults = await page.evaluate(() => {
        const els = [...document.querySelectorAll(".ga-header-in a, .ga-header-in button")].filter((e) => e.checkVisibility()), r = els.map((e) => e.getBoundingClientRect()), out = [];
        const n = (e) => (e.textContent || e.getAttribute("aria-label")).trim();
        els.forEach((e, i) => {
          if (r[i].left < 0 || r[i].right > innerWidth) out.push(`${n(e)} leaves the screen`);
          if (r[i].height < 43.5 || r[i].width < 43.5) out.push(`${n(e)} is ${r[i].width} x ${r[i].height}`);
          for (let j = i + 1; j < els.length; j++) if (r[i].left < r[j].right - 1 && r[j].left < r[i].right - 1 && r[i].top < r[j].bottom - 1 && r[j].top < r[i].bottom - 1) out.push(`${n(e)} covers ${n(els[j])}`);
        });
        if (document.querySelector(".ga-header-in").offsetHeight > 73) out.push("two rows");
        return out;
      });
      assert.deepEqual(faults, [], `at ${width}`);
    }
    await context.close();
  });
}

test("artists on a phone: the sign-in is in the menu, reached with the keyboard", async () => {
  const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 390, height: 844 }, api: mockApi({}) });
  await page.goto(`http://${PROD_HOST}:${site.port}/dashboard/`);
  await settle(page);
  await page.focus("[data-ga-menu]");
  await page.keyboard.press("Enter");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.textContent, document.activeElement.getAttribute("href")]), ["Artist sign-in", "/connect/"]);
  await context.close();
});

test("Artist sign-in leads to the wallet sign-in when it is pressed", async () => {
  const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, api: mockApi({}) });
  await page.goto(`http://${PROD_HOST}:${site.port}/dashboard/`);
  await settle(page, 400);
  await page.click("[data-ga-account]");
  await page.waitForURL("**/connect/");
  await context.close();
});

test("the menu opens at every width that shows its button; signed in, it does not ask an artist to sign in", async () => {
  for (const [path, routes] of [["/dashboard/", { "GET /v1/me": artist }], ["/make/", {}]]) {
    const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, api: mockApi(routes) });
    await page.goto(`http://${PROD_HOST}:${site.port}${path}`);
    await settle(page, 400);
    for (const width of [320, 390, 768, 1020, 1021, 1024, 1120, 1121, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const folded = await page.isVisible("[data-ga-menu]");
      assert.equal(await page.isVisible(".ga-nav"), !folded, `${path} ${width}: the menu or its button`);
      if (!folded) continue;
      await page.click("[data-ga-menu]");
      assert.equal(await page.isVisible("#ga-drawer nav a"), true, `${path} ${width}: open`);
      assert.equal(await page.isVisible(".ga-drawer-signin"), false, `${path} ${width}`);
      await page.click("[data-ga-menu]");
      assert.equal(await page.isVisible("#ga-drawer"), false, `${path} ${width}: closed`);
    }
    await context.close();
  }
});

test("For artists lands below the header, also from the open menu of the same page", async () => {
  const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 390, height: 844 }, api: mockApi({}) });
  const clear = () => page.evaluate(() => document.getElementById("for-artists").getBoundingClientRect().top - document.querySelector(".ga-header").getBoundingClientRect().bottom);
  await page.goto(`http://${PROD_HOST}:${site.port}/how/#for-artists`);
  await settle(page);
  assert.ok(await clear() >= 0);
  await page.evaluate(() => scrollTo(0, 0));
  await page.click("[data-ga-menu]");
  await page.click('#ga-drawer a[href="/how/#for-artists"]');
  await page.waitForTimeout(200);
  assert.equal(await page.getAttribute("[data-ga-menu]", "aria-expanded"), "false");
  assert.ok(await clear() >= 0, "the closed menu covers nothing");
  await context.close();
});

test("no page is wider than a screen of 320", { timeout: 120_000 }, async () => {
  const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 320, height: 700 }, api: mockApi({}) });
  const wide = [];
  for (const [p, html] of pages()) {
    if (/http-equiv="refresh"/.test(html)) continue;
    await page.goto(`http://${PROD_HOST}:${site.port}/${p.replace(/index\.html$/, "")}`);
    await page.waitForTimeout(100);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 0) wide.push(`${p}: ${over}`);
  }
  assert.deepEqual(wide, []);
  await context.close();
});

test("Home: no card covers another, from 320 to 760", async () => {
  const { page, context } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 320, height: 640 }, reducedMotion: "reduce", api: mockApi({}) });
  await page.goto(`http://${PROD_HOST}:${site.port}/`);
  await settle(page);
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [600, 700], [760, 700]]) {
    await page.setViewportSize({ width, height });
    const r = await page.$$eval(".gl-hud-right > *, .gl-card, .gl-hud-stack, .gl-down", (els) => els.map((e) => { const b = e.getBoundingClientRect(); return { n: e.className, t: b.top, b: b.bottom, l: b.left, r: b.right }; }));
    for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) assert.ok(r[i].b <= r[j].t + 1 || r[j].b <= r[i].t + 1 || r[i].r <= r[j].l + 1 || r[j].r <= r[i].l + 1, `${r[i].n} and ${r[j].n} at ${width}`);
  }
  await context.close();
});
