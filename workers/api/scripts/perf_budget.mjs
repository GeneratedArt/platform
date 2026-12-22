#!/usr/bin/env node
// REL-603 (#96): performance budget over the built site.
// Usage: node workers/api/scripts/perf_budget.mjs [siteDir=_site] [--write-maker-baseline]
//
// For every built page: the scripts (<script src>) and stylesheets
// (<link rel=stylesheet>) it loads, their gzip -9 size, and any third-party
// origin it references for a script, stylesheet, font or preload. Consumer
// routes (perf-budget.json) must stay within the limits and must not load
// the wallet bundles; maker bundles must not grow more than growth_pct over
// the pinned baseline. Exits 1 naming each breach (page, bundle, bytes).
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const args = process.argv.slice(2);
const site = resolve(ROOT, args.find((a) => !a.startsWith("--")) || "_site");
const writeBaseline = args.includes("--write-maker-baseline");
const budgetPath = process.env.PERF_BUDGET ? resolve(process.env.PERF_BUDGET) : join(ROOT, "perf-budget.json");
const budget = JSON.parse(readFileSync(budgetPath, "utf8"));

const gz = new Map();
export function gzipBytes(path) {
  if (!gz.has(path)) gz.set(path, gzipSync(readFileSync(path), { level: 9 }).length);
  return gz.get(path);
}

function pages(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) pages(p, out);
    else if (n.endsWith(".html")) out.push(p);
  }
  return out;
}

const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i")) || tag.match(new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`, "i")) || [])[1];

export function assetsOf(html) {
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => attr(m[0], "src")).filter(Boolean);
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const styles = links.filter((l) => /rel\s*=\s*["']?stylesheet/i.test(l)).map((l) => attr(l, "href")).filter(Boolean);
  const fetched = links.filter((l) => /rel\s*=\s*["']?(stylesheet|preload|preconnect|modulepreload|dns-prefetch)/i.test(l)).map((l) => attr(l, "href")).filter(Boolean);
  const thirdParty = [...new Set([...scripts, ...fetched].filter((u) => /^(https?:)?\/\//i.test(u)).map((u) => new URL(u, "https://site.invalid").origin))];
  return { scripts, styles, thirdParty };
}

function routeOf(file) {
  const r = "/" + relative(site, file).replace(/\\/g, "/").replace(/index\.html$/, "");
  return r;
}

const local = (u) => join(site, u.split(/[?#]/)[0]);
const sum = (urls) => urls.filter((u) => !/^(https?:)?\/\//i.test(u)).reduce((n, u) => n + (existsSync(local(u)) ? gzipBytes(local(u)) : 0), 0);

function main() {
  if (!existsSync(join(site, "index.html"))) { console.error(`perf-budget: no built site at ${site}`); process.exit(2); }
  const breaches = [];
  const report = [];
  const C = budget.consumer;
  const byRoute = new Map(pages(site).map((f) => [routeOf(f), f]));
  for (const route of C.routes) {
    const f = byRoute.get(route);
    if (!f) { breaches.push(`${route}: consumer route missing from the build`); continue; }
    const { scripts, styles, thirdParty } = assetsOf(readFileSync(f, "utf8"));
    const js = sum(scripts), css = sum(styles);
    report.push({ route, js, css, third: thirdParty.length, scripts: scripts.length });
    for (const s of scripts) if (C.forbidden_scripts.includes(s.split(/[?#]/)[0])) breaches.push(`${route}: loads ${s} (wallet bundle on a consumer page)`);
    if (js > C.script_gzip_max) breaches.push(`${route}: scripts ${js} B gzip > ${C.script_gzip_max} (${scripts.map((s) => `${s} ${sum([s])}`).join(", ")})`);
    if (css > C.style_gzip_max) breaches.push(`${route}: styles ${css} B gzip > ${C.style_gzip_max} (${styles.map((s) => `${s} ${sum([s])}`).join(", ")})`);
    if (thirdParty.length > C.third_party_origins_max) breaches.push(`${route}: third-party origins ${thirdParty.join(", ")}`);
  }
  // A page added to a consumer section must be on the list, or nothing above checks it.
  for (const route of byRoute.keys()) {
    if ((C.sections ?? []).some((x) => route.startsWith(x)) && !C.routes.includes(route)) breaches.push(`${route}: consumer page not listed in perf-budget.json (consumer.routes)`);
  }
  // Maker bundles: pinned baseline, growth limit.
  const M = budget.maker;
  const jsDir = join(site, "assets/js");
  if (writeBaseline) {
    M.bundles_gzip = {};
    // Pin only bundles no consumer route loads: consumer bundles are held by
    // the per-page consumer limits instead, so they can change shape freely.
    const consumerScripts = new Set();
    for (const route of C.routes) { const f = byRoute.get(route); if (f) assetsOf(readFileSync(f, "utf8")).scripts.forEach((s) => consumerScripts.add(s.split(/[?#]/)[0])); }
    for (const n of readdirSync(jsDir).filter((n) => /^ga-.*\.js$/.test(n)).sort()) {
      if (!consumerScripts.has(`/assets/js/${n}`)) M.bundles_gzip[`/assets/js/${n}`] = gzipBytes(join(jsDir, n));
    }
    writeFileSync(budgetPath, JSON.stringify(budget, null, 2) + "\n");
    console.log(`perf-budget: wrote ${Object.keys(M.bundles_gzip).length} bundle baselines to perf-budget.json`);
  }
  for (const [b, base] of Object.entries(M.bundles_gzip)) {
    const p = join(site, b);
    if (!existsSync(p)) continue;
    const now = gzipBytes(p);
    if (now > base * (1 + M.growth_pct / 100)) breaches.push(`${b}: ${now} B gzip > baseline ${base} + ${M.growth_pct}%`);
  }
  console.table(report);
  if (breaches.length) {
    console.error("perf-budget: FAIL\n  " + breaches.join("\n  "));
    process.exit(1);
  }
  console.log(`perf-budget: ok (${report.length} consumer routes, ${Object.keys(M.bundles_gzip).length} pinned bundles)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
