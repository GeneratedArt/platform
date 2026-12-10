// REL-005 (#29) / REL-304 (#35) classification of a browser's divergence from
// the Chromium render (the master is rendered in Chromium). Same recipe as the
// master comparison (synthetic-01), same frame (capture 12 s = frame 360),
// 600×800, the player's call pattern without yielding (equal to direct,
// asserted in engine.probe). Two questions, frame by frame against Chromium:
//   1. arithmetic: is the stream of canvas commands (every call and property
//      write, numbers exact) the same? The first frame and op where it is not
//      is a JS-engine difference (Math, string formatting), not drawing.
//   2. rasterisation: with the same commands, from which frame do the pixels
//      differ, and which op first? From identical pixels before that frame,
//      its ops are replayed prefix by prefix in both browsers; the first
//      prefix whose pixels part names the op.
// Diagnostics only: no threshold is read or changed here.
//   ENGINE_BROWSERS=chromium,webkit OPS_STYLES=flow OPS_OUT=ops.json node --test test/browser/engine.ops.test.mjs
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { BROWSERS, launch, loadPlaywright, openRef } from "./harness.mjs";

const RECIPE = JSON.parse(readFileSync(new URL("../../../render-spike/fixtures/recipe.synthetic-01.json", import.meta.url), "utf8")).recipe;
const STYLES = (process.env.OPS_STYLES || "flow,light,pigment,diffuse,geo,type").split(",");
const LAST = Number(process.env.OPS_LAST || 360);
const SIZE = { width: 600, height: 800 };
const pw = await loadPlaywright();

// OPS_SELF=1 adds a second Chromium as a control: it must classify as identical.
const names = ["chromium", ...BROWSERS.filter((b) => b !== "chromium"), ...(process.env.OPS_SELF ? ["chromium#control"] : [])];
const pages = {};
const closers = [];
after(async () => { for (const c of closers) await c(); });

const firstDiff = (a, b, k) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i][k] !== b[i][k]) return a[i].frame; return null; };
const cutsBetween = (lo, hi, parts) => { const s = new Set(); for (let i = 1; i <= parts; i++) s.add(lo + Math.ceil(((hi - lo) * i) / parts)); return [...s].filter((n) => n > lo && n <= hi); };

/** First op index (0-based) whose rasterisation parts the two browsers, on the kept frame. */
async function rasterOp(ref, other, n) {
  let lo = 0, hi = n; // pixels equal after `lo` ops (0: the canvas before the frame), differ after `hi`
  while (hi - lo > 1) {
    const cuts = cutsBetween(lo, hi, 32);
    const [a, b] = await Promise.all([ref, other].map((p) => p.evaluate((c) => window.__engineRef.rasterCuts(c), cuts)));
    const i = a.cuts.findIndex((x, j) => x.sha !== b.cuts[j].sha);
    if (i < 0) return null; // equal at every cut up to hi: should not happen when hi = n differs
    hi = a.cuts[i].n; lo = i === 0 ? lo : a.cuts[i - 1].n;
  }
  const [a, b] = await Promise.all([ref, other].map((p) => p.evaluate((c) => window.__engineRef.rasterCuts(c, { rgba: true }), [hi])));
  const da = Buffer.from(a.rgba, "base64"), db = Buffer.from(b.rgba, "base64");
  let count = 0, max = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let p = 0; p < da.length; p += 4) {
    let d = 0; for (let ch = 0; ch < 4; ch++) d = Math.max(d, Math.abs(da[p + ch] - db[p + ch]));
    if (d) { count++; max = Math.max(max, d); const px = p / 4, x = px % SIZE.width, y = (px / SIZE.width) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  const ctx = (await ref.evaluate(([f, c]) => window.__engineRef.opsSlice(f, c), [Math.max(0, hi - 12), Math.min(12, hi)])).ops;
  return { op_index: hi - 1, op: ctx[ctx.length - 1], preceding: ctx.slice(0, -1), pixels_differing: count, max_channel_diff: max, bbox: count ? [x0, y0, x1, y1] : null };
}

/** First op index where the two kept streams differ, with both ops. */
async function opDiff(ref, other) {
  const [na, nb] = await Promise.all([ref, other].map((p) => p.evaluate(() => window.__engineRef.opsSlice(0, 0).n)));
  for (let from = 0; from < Math.max(na, nb); from += 500) {
    const [a, b] = await Promise.all([ref, other].map((p) => p.evaluate(([f]) => window.__engineRef.opsSlice(f, 500).ops, [from])));
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return { op_index: from + i, chromium: a[i] ?? null, other: b[i] ?? null, n_chromium: na, n_other: nb };
  }
  return null;
}

test(`classification against chromium: ${names.join(", ")} · ${STYLES.join(",")} · frames 1..${LAST} at ${SIZE.width}×${SIZE.height}`, async (t) => {
  for (const name of names) {
    const { browser, skip } = await launch(pw, name.split("#")[0]);
    if (skip) { t.diagnostic(`skip ${name}: ${skip}`); continue; }
    const { page, close } = await openRef(browser);
    pages[name] = { page, version: browser.version() };
    closers.push(async () => { await close(); await browser.close(); });
  }
  // like engine.probe: no launchable Chromium (a job without the engine browsers) is a skip, not a failure
  if (!pages.chromium) return t.skip("chromium did not launch");
  const rows = [];
  for (const style of STYLES) {
    const job = { recipe: RECIPE, style, ...SIZE };
    const frames = {};
    for (const name of Object.keys(pages)) frames[name] = await pages[name].page.evaluate(([j, l]) => window.__engineRef.opsFrames(j, l), [job, LAST]);
    for (const name of Object.keys(pages)) {
      if (name === "chromium") continue;
      const ref = pages.chromium.page, other = pages[name].page;
      const row = { browser: `${name} ${pages[name].version}`, reference: `chromium ${pages.chromium.version}`, style,
        first_ops_frame: firstDiff(frames.chromium, frames[name], "ops"), first_px_frame: firstDiff(frames.chromium, frames[name], "px"),
        ops_equal_frames: frames.chromium.filter((f, i) => f.ops === frames[name][i]?.ops).length, frames: LAST };
      if (row.first_ops_frame !== null) {
        await Promise.all([ref, other].map((p) => p.evaluate(([j, l, k]) => window.__engineRef.opsFrames(j, l, k), [job, row.first_ops_frame, row.first_ops_frame])));
        row.first_op = await opDiff(ref, other);
      }
      // rasterisation is classified only where the commands still agree (that frame and every one before it)
      if (row.first_px_frame !== null && (row.first_ops_frame === null || row.first_px_frame < row.first_ops_frame)) {
        const f = row.first_px_frame;
        await Promise.all([ref, other].map((p) => p.evaluate(([j, l, k]) => window.__engineRef.opsFrames(j, l, k), [job, f, f])));
        // the replay is faithful: all of the frame's ops from the canvas before it give the recorded pixels, in each browser
        const full = await Promise.all([ref, other].map((p) => p.evaluate((n) => window.__engineRef.rasterCuts([n]), frames.chromium[f - 1].n)));
        row.replay_faithful = full[0].cuts[0].sha === frames.chromium[f - 1].px && full[1].cuts[0].sha === frames[name][f - 1].px;
        row.raster = await rasterOp(ref, other, frames.chromium[f - 1].n);
      }
      row.class = row.first_px_frame === null && row.first_ops_frame === null ? "identical"
        : row.first_ops_frame !== null && (row.first_px_frame === null || row.first_ops_frame <= row.first_px_frame) ? "arithmetic (commands differ first)"
        : row.first_ops_frame === null ? "rasterisation only (commands identical every frame)"
        : "rasterisation first, then commands";
      rows.push(row);
      t.diagnostic(`ops ${JSON.stringify(row)}`);
    }
  }
  for (const r of rows.filter((x) => x.browser.startsWith("chromium#control"))) assert.equal(r.class, "identical", "the Chromium control is identical to Chromium");
  if (process.env.OPS_OUT) writeFileSync(process.env.OPS_OUT, JSON.stringify(rows, null, 2));
});
