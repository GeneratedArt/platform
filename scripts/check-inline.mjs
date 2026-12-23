#!/usr/bin/env node
// REL-607b (#98): inline script ratchet over the built site.
// Usage: node scripts/check-inline.mjs [_site] [--write]
//
// A CSP without 'unsafe-inline' blocks inline <script> blocks and on*
// attributes. Pages that still carry them are listed in
// scripts/inline-scripts.allow.txt with a count; the check fails when a
// page not on the list gains one, when a listed page gains more, and when a
// listed page is cleaner than its entry (so the list only shrinks).
// /studio/preview/ runs user code by design and is exempt.
// Markup that a client bundle writes (ga-*.js) counts too: it has no allow-list.
// JSON-LD and template <script> types are data, not script, and are ignored.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ALLOW = join(ROOT, "scripts", "inline-scripts.allow.txt");
const EXEMPT = new Set(["/studio/preview/"]);
const EXEC_TYPES = /^(|text\/javascript|application\/javascript|module)$/i;

// Index of the character after a script end tag, or -1 when the element is
// unclosed. Accepts whitespace before ">" so `</script >` counts as the end.
function scriptEnd(html, from) {
  const lower = html.toLowerCase();
  let i = from;
  while (i < html.length) {
    const end = lower.indexOf("</script", i);
    if (end < 0) return -1;
    let j = end + "</script".length;
    while (j < html.length && html.charCodeAt(j) <= 32) j++;
    if (html[j] === ">") return j + 1;
    i = end + 1;
  }
  return -1;
}

export function inlineCount(html) {
  let n = 0;
  const outside = [];
  let cursor = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = m[1];
    outside.push(html.slice(cursor, m.index));
    const close = scriptEnd(html, m.index + m[0].length);
    cursor = close === -1 ? html.length : close;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || "";
    if (EXEC_TYPES.test(type)) n++;
    if (close === -1) break;
  }
  outside.push(html.slice(cursor));
  // on* event-handler attributes on tags. Script bodies are omitted above so
  // an onclick written inside a script string is not counted twice.
  for (const _ of outside.join("").matchAll(/<[a-z][^>]*\son[a-z]+\s*=\s*["'][^"']*["'][^>]*>/gi)) n++;
  return n;
}

/** An on* attribute inside a tag that a script writes as text, or null. */
export function handlerInMarkup(js) {
  return js.match(/<[a-z][a-z0-9]*\s[^<>`]*?\s(on[a-z]+)\s*=\s*\\?["']/i)?.[1] ?? null;
}

function pages(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "assets") pages(p, out); }
    else if (n.endsWith(".html")) out.push(p);
  }
  return out;
}

export function parseAllow(text) {
  const m = new Map();
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const [route, count] = t.split(/\s+/);
    m.set(route, Number(count));
  }
  return m;
}

function main() {
  const args = process.argv.slice(2);
  const site = resolve(ROOT, args.find((a) => !a.startsWith("--")) || "_site");
  const found = new Map();
  for (const f of pages(site)) {
    const route = "/" + relative(site, f).replace(/\\/g, "/").replace(/index\.html$/, "");
    if (EXEMPT.has(route)) continue;
    const n = inlineCount(readFileSync(f, "utf8"));
    if (n) found.set(route, n);
  }
  if (args.includes("--write")) {
    const lines = ["# REL-607b (#98): pages that still carry inline script, with a count.", "# Shrink-only: scripts/check-inline.mjs fails on a new page, a higher count,", "# or an entry that is now cleaner than listed. Exempt: /studio/preview/.", ...[...found].sort().map(([r, n]) => `${r} ${n}`), ""];
    writeFileSync(ALLOW, lines.join("\n"));
    console.log(`check-inline: wrote ${found.size} entries`);
    return;
  }
  const errors = [];
  const js = join(site, "assets", "js");
  for (const n of existsSync(js) ? readdirSync(js).filter((n) => /^ga-.*\.js$/.test(n)) : []) {
    const m = handlerInMarkup(readFileSync(join(js, n), "utf8"));
    if (m) errors.push(`/assets/js/${n}: writes markup with an inline handler (${m}); add a listener instead`);
  }
  const allow = existsSync(ALLOW) ? parseAllow(readFileSync(ALLOW, "utf8")) : new Map();
  for (const [r, n] of found) {
    if (!allow.has(r)) errors.push(`${r}: ${n} inline script(s) or on* attribute(s); move them to a bundle`);
    else if (n > allow.get(r)) errors.push(`${r}: ${n} inline, allow-list says ${allow.get(r)}`);
  }
  for (const [r, n] of allow) {
    const now = found.get(r) || 0;
    if (now < n) errors.push(`${r}: now ${now}, allow-list says ${n}; lower or remove the entry`);
  }
  if (errors.length) { console.error("check-inline: FAIL\n  " + errors.join("\n  ")); process.exit(1); }
  console.log(`check-inline: ok (${found.size} pages still inline, ${[...found.values()].reduce((a, b) => a + b, 0)} blocks; consumer pages none)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
