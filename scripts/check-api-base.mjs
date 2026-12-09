#!/usr/bin/env node
// Static guard for REL-001 (#21): one API-base resolver across the built site.
//
// Usage: node scripts/check-api-base.mjs [siteDir=_site]
// Run after `bundle exec jekyll build`. Exits non-zero with a list of
// offending files. Checks:
//   1. In every built page, `get("api")` / `get('api')` appears only inside
//      the output of _includes/ga/api-base.html (at most once per page).
//   2. `localhost:8787` appears in no built page and in no committed bundle
//      that a page loads (assets/js/*.js).
//   3. /connect/ carries no developer override text and no #ga-api-base.
//   4. Every page that loads a ga-* bundle also carries the resolver.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const site = process.argv[2] || "_site";
const RESOLVER_MARK = "window.GA_API_BASE = base.replace(";
const errors = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

if (!existsSync(join(site, "index.html"))) {
  console.error(`check-api-base: ${site}/index.html missing; build the site first`);
  process.exit(2);
}

const files = walk(site);
for (const file of files.filter((f) => f.endsWith(".html"))) {
  const rel = relative(site, file);
  const text = readFileSync(file, "utf8");
  const reads = [...text.matchAll(/get\(\s*["']api["']\s*\)/g)];
  const hasResolver = text.includes(RESOLVER_MARK);
  if (reads.length > 1) errors.push(`${rel}: ${reads.length} reads of ?api= (only the shared resolver may read it)`);
  if (reads.length === 1) {
    const start = text.lastIndexOf("<script", reads[0].index);
    const end = text.indexOf("</script>", reads[0].index);
    if (!text.slice(start, end).includes(RESOLVER_MARK)) errors.push(`${rel}: reads ?api= outside the shared resolver`);
  }
  if (text.includes("localhost:8787")) errors.push(`${rel}: contains localhost:8787`);
  if (/\/assets\/js\/ga-[\w-]+\.js/.test(text) && !hasResolver) errors.push(`${rel}: loads a ga bundle but has no API-base resolver`);
}

for (const file of files.filter((f) => /assets\/js\/ga-[\w-]+\.js$/.test(f))) {
  if (readFileSync(file, "utf8").includes("localhost:8787")) errors.push(`${relative(site, file)}: bundle contains localhost:8787`);
}

const connect = readFileSync(join(site, "connect/index.html"), "utf8");
if (connect.includes("Override with")) errors.push("connect/index.html: still shows the ?api= override text");
if (/id=["']ga-api-base["']/.test(connect)) errors.push("connect/index.html: still has #ga-api-base");

if (errors.length) {
  console.error(`check-api-base: ${errors.length} problem(s)\n  ` + errors.join("\n  "));
  process.exit(1);
}
console.log(`check-api-base: ok (${files.filter((f) => f.endsWith(".html")).length} pages)`);
