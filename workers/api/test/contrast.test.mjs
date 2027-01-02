// REL-602 (#38): text colour pairs used on paper meet 4.5:1. The values are
// read from the CSS files the site ships, so a token change that breaks
// contrast fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = (f) => readFileSync(new URL(`../../../assets/css/${f}`, import.meta.url), "utf8");
const brand = css("brand.css");
const ui = css("ga-ui.css");

function token(src, name) {
  const m = src.match(new RegExp(`--${name}:\\s*([^;]+);`));
  assert.ok(m, `token --${name} not found`);
  return m[1].trim();
}

function parse(c) {
  c = c.trim();
  let m = c.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`cannot parse colour ${c}`);
}
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = ([r, g, b]) => {
  const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
export function contrast(fg, bg) {
  const B = parse(bg), F = over(parse(fg), B);
  const [a, b] = [lum(F), lum(B)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const paper = token(brand, "ga-paper");
const ink = token(brand, "ga-ink");
const accent = token(brand, "ga-accent");

const pairs = [
  ["mute text on paper", token(brand, "ga-mute"), paper],
  ["warn text on paper", token(ui, "ga-warn"), paper],
  ["ok text on paper", token(ui, "ga-ok"), paper],
  ["err text on paper", token(ui, "ga-err"), paper],
  ["white text on accent (primary button)", token(brand, "ga-on-accent"), accent],
  ["paper text on ink (skip link, ink button)", paper, ink],
  ["mute text on band (disabled button)", token(brand, "ga-mute"), token(brand, "ga-band")],
  ["focus ring on paper", token(brand, "ga-focus"), paper],
  ["accent-as-text on paper (numerals, eyebrow marks)", token(brand, "ga-accent-text"), paper],
];

for (const [name, fg, bg] of pairs) {
  test(`contrast ≥ 4.5:1 — ${name}`, () => {
    const r = contrast(fg, bg);
    assert.ok(r >= 4.5, `${name}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
  });
}

test("accent buttons use the white made for them, not ink (ink on accent is below 4.5:1)", () => {
  assert.ok(contrast(ink, accent) < 4.5, "sanity: ink on accent is the failing pair");
  const rule = ui.match(/\.ga-btn--accent, \.ga-page a\.ga-btn--accent \{([^}]*)\}/);
  assert.ok(rule && /color:\s*var\(--ga-on-accent\)/.test(rule[1]), "ga-btn--accent text colour");
  const legacy = brand.match(/\.btn-accent, \.btn-accent:link \{([^}]*)\}/);
  assert.ok(legacy && /color:\s*var\(--ga-on-accent\)/.test(legacy[1]), ".btn-accent text colour");
});

test("--ga-mute-2 is never used as a text colour", () => {
  for (const [file, src] of [["ga-ui.css", ui], ["brand.css", brand], ["ga-make.css", css("ga-make.css")]]) {
    const bad = src.split("\n").filter((l) => /(^|[;{\s])color:\s*var\(--ga-mute-2\)/.test(l));
    assert.deepEqual(bad, [], `${file} uses --ga-mute-2 for text`);
  }
});

test("disabled buttons are dashed with mute text, not a low-contrast fill", () => {
  const rule = ui.match(/\.ga-btn\[disabled\], \.ga-btn\[aria-disabled="true"\] \{([^}]*)\}/);
  assert.ok(rule, "disabled rule present");
  assert.match(rule[1], /dashed/);
  assert.match(rule[1], /color:\s*var\(--ga-mute\)/);
});

test("accent is never a text colour: text uses --ga-accent-text", () => {
  for (const f of ["brand.css", "ga-ui.css", "ga-make.css", "ga-landing.css", "ga-objects.css", "ga-makers.css", "ga-bell.css"]) {
    const bad = css(f).split("\n").filter((l) => /(^|[;{\s])color:\s*var\(--ga-accent\)/.test(l));
    assert.deepEqual(bad, [], `${f} uses --ga-accent as a text colour`);
  }
});
