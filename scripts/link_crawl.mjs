#!/usr/bin/env node
// Internal link crawl over the built site (REL-003, GeneratedArt/platform#24).
//
//   node scripts/link_crawl.mjs [_site] [--allow scripts/link_crawl.allow.txt] [--json]
//
// Every internal href/src in _site/**/*.html must resolve to a file the
// static-assets Worker would serve (same pretty-URL rules: /x/ -> x/index.html,
// /x -> x.html or x/index.html). External URLs, mailto:, tel:, data:, javascript:,
// fragments and Liquid leftovers are skipped. Allow-list lines are
// `<route>  # REL-601 (#95) <reason>` and every line must cite #95.
// Exit 0 = clean, 1 = broken links, 2 = usage / allow-list format error.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function listHtml(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listHtml(p));
    else if (e.name.endsWith(".html")) out.push(p);
  }
  return out;
}

const ATTR = /\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const SRCSET = /\ssrcset\s*=\s*"([^"]*)"/gi;

// Inline scripts and templates hold strings that are not rendered links. Their
// ranges are skipped rather than stripped, so nothing here rewrites HTML.
const SKIP = /<(script|template)\b[^>]*>/gi;
function skippedRanges(html) {
  const ranges = [];
  const lower = html.toLowerCase();
  let m;
  SKIP.lastIndex = 0;
  while ((m = SKIP.exec(html))) {
    const close = lower.indexOf(`</${m[1].toLowerCase()}`, SKIP.lastIndex);
    const end = close < 0 ? html.length : close;
    ranges.push([m.index, end]);
    SKIP.lastIndex = end;
  }
  return ranges;
}

export function extractLinks(html) {
  const ranges = skippedRanges(html);
  const inside = (i) => ranges.some(([a, b]) => i >= a && i < b);
  const out = [];
  let m;
  for (const re of [ATTR, SRCSET]) re.lastIndex = 0;
  while ((m = ATTR.exec(html))) if (!inside(m.index)) out.push(m[1] ?? m[2]);
  while ((m = SRCSET.exec(html))) if (!inside(m.index)) for (const part of m[1].split(",")) out.push(part.trim().split(/\s+/)[0]);
  return out.filter(Boolean);
}

export function isInternal(url) {
  if (/^(https?:)?\/\//i.test(url)) return false;
  if (/^(mailto|tel|data|javascript|blob|about):/i.test(url)) return false;
  if (url.startsWith("#")) return false;
  if (/\{\{|\{%|\$\{/.test(url)) return false; // template leftovers are a different defect class
  return true;
}

// Resolve a link to the file the static Worker would serve, or null.
export function resolveTarget(siteDir, fromFile, url) {
  const clean = url.split("#")[0].split("?")[0];
  if (!clean) return fromFile;
  let p;
  try {
    p = decodeURIComponent(clean);
  } catch {
    p = clean;
  }
  const rel = p.startsWith("/") ? p : posix.join(posix.dirname("/" + relative(siteDir, fromFile).split("\\").join("/")), p);
  const abs = join(siteDir, posix.normalize(rel));
  if (!abs.startsWith(siteDir)) return null;
  const candidates = rel.endsWith("/") ? [join(abs, "index.html")] : [abs, abs + ".html", join(abs, "index.html")];
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

export function parseAllow(text) {
  const entries = new Map();
  const errors = [];
  text.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const [route, ...rest] = t.split(/\s+#\s*/);
    const note = rest.join(" # ");
    if (!/REL-601 \(#95\)/.test(note)) errors.push(`line ${i + 1}: allow-list entry must cite "REL-601 (#95)": ${t}`);
    entries.set(route.trim(), note);
  });
  return { entries, errors };
}

export function crawl(siteDir, allow = new Map()) {
  const broken = [];
  const allowedHits = new Set();
  let checked = 0;
  for (const file of listHtml(siteDir)) {
    const html = readFileSync(file, "utf8");
    for (const url of extractLinks(html)) {
      if (!isInternal(url)) continue;
      checked++;
      if (resolveTarget(siteDir, file, url)) continue;
      const route = url.split("#")[0].split("?")[0];
      if (allow.has(route)) {
        allowedHits.add(route);
        continue;
      }
      broken.push({ page: "/" + relative(siteDir, file).split("\\").join("/"), link: url });
    }
  }
  const unusedAllow = [...allow.keys()].filter((r) => !allowedHits.has(r));
  return { checked, broken, unusedAllow };
}

function main(argv) {
  const siteDir = resolve(argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--allow") || join(root, "_site"));
  const allowPath = argv.includes("--allow") ? argv[argv.indexOf("--allow") + 1] : join(root, "scripts", "link_crawl.allow.txt");
  if (!existsSync(join(siteDir, "index.html"))) {
    console.error(`${siteDir} has no index.html; build the site first`);
    process.exit(2);
  }
  const { entries, errors } = existsSync(allowPath) ? parseAllow(readFileSync(allowPath, "utf8")) : { entries: new Map(), errors: [] };
  if (errors.length) {
    for (const e of errors) console.error(e);
    process.exit(2);
  }
  const r = crawl(siteDir, entries);
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    for (const b of r.broken) console.log(`BROKEN  ${b.page} -> ${b.link}`);
    for (const u of r.unusedAllow) console.log(`STALE ALLOW  ${u} (no longer broken; remove it)`);
    console.log(`${r.checked} internal links checked; ${r.broken.length} broken; ${entries.size} allow-listed; ${r.unusedAllow.length} stale allow entries`);
  }
  process.exit(r.broken.length || r.unusedAllow.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
