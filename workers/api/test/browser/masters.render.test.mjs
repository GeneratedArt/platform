// REL-307 (#53): the print-master renderer against the real engine page in a real browser.
// Run: npm run test:browser. MASTER_FULL=1 adds one full-size 3600 × 4800 render per style.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { BROWSERS, THRESHOLDS, compare, engineRefBundle, launch, loadPlaywright, openRef, renderDown } from "./harness.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";
import { loadModule } from "../helpers/app.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { decodePng, pixelSha256 } from "../../../render-spike/tools/png_master.mjs";

const B = await loadModule("src/masters/browser.ts", "master-browser-b");
const V = await loadModule("src/masters/verify.ts", "master-verify-b");
const C = await loadModule("src/consumer/pieces/crypto.ts", "piece-crypto-b");
const { recipeKey } = await loadModule("src/db/consumer/pieces.ts", "pieces-db-b");
const STYLES = ["flow", "pigment", "diffuse", "light", "geo", "type"];
const WHOLE = { x: 0, y: 0, scale: 1000 };
const T = 12000, ID = "00000000-0000-4000-8000-0000000000aa";
const points = syntheticRecipe(1).points.map((p) => Math.round(p * 65535));
const pw = await loadPlaywright();

for (const name of BROWSERS) {
  const { browser, skip } = await launch(pw, name);
  after(() => browser?.close());

  /** The service's renderer; only the browser's origin is local. */
  async function draw(style, width, height, crop = WHOLE) {
    const env = { CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SITE_ORIGIN: "https://engine.test" };
    await env.CONSUMER_BUCKET.put(recipeKey(ID), await C.encryptRecipe(env.PIECE_KEY_V1, 1, ID, { schema_version: 1, engine_version: "1.0.0", style_id: style, capture_t_ms: T, points_q16: points }));
    const requests = [];
    const open = async () => {
      const ctx = await browser.newContext();
      return {
        version: () => browser.version(), close: () => ctx.close(),
        newPage: async () => {
          const page = await ctx.newPage(), js = await engineRefBundle();
          await page.route("**/*", (r) => { requests.push(r.request().url()); return r.fulfill({ contentType: "text/html", body: `<!doctype html><html><body><p>ref</p><script>${js}</script></body></html>` }); });
          return page;
        },
      };
    };
    const job = { id: ID, piece_id: ID, variant_id: "v", crop, crop_hash: "c", engine_version: "1.0.0", width_px: width, height_px: height };
    const out = await B.browserRenderer(env, open).render(job);
    return { ...out, requests };
  }
  const verify = (b, width, height) => V.verifyMasterStream(new Blob([b]).stream(), { width, height });
  const boxed = (page, png) => page.evaluate(([b64, w, h, W, H]) => {
    const px = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), k = w / W, out = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let ch = 0; ch < 4; ch++) {
      let s = 0;
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += ch === 3 ? 255 : px[((y * k + j) * w + x * k + i) * 3 + ch];
      out[(y * W + x) * 4 + ch] = Math.round(s / (k * k));
    }
    let r = ""; for (const v of out) r += String.fromCharCode(v);
    return { width: W, height: H, rgba_b64: btoa(r) };
  }, [Buffer.from(png.data).toString("base64"), png.width, png.height, THRESHOLDS.compare_w, THRESHOLDS.compare_h]);

  test(`[${name}] every style: the stored recipe becomes a verified master that repeats exactly, equals the engine's picture, and the page requests nothing else`, { skip }, async () => {
    const { page, close } = await openRef(browser);
    for (const style of STYLES) {
      const a = await draw(style, 900, 1200), b = await draw(style, 900, 1200);
      const v = await verify(a.master, 900, 1200);
      assert.equal(v.ok, true, `${style}: ${v.code}`);
      assert.equal((await verify(a.preview, 900, 1200)).ok, true, style);
      assert.equal(pixelSha256(Buffer.from(a.master)), pixelSha256(Buffer.from(b.master)), style);
      const ref = await page.evaluate((j) => window.__engineRef.render(j), { recipe: { v: 1, points: points.map((q) => q / 65535) }, style, captureT: T, width: 900, height: 1200 });
      assert.equal(pixelSha256(Buffer.from(a.master)), ref.sha256_pixels, `${style}: master and engine differ`);
      assert.deepEqual(a.requests, ["https://engine.test/engine/ref/"]);
      assert.match(a.version, /engine 1\.0\.0$/);
    }
    await close();
  });

  test(`[${name}] a crop prints the part of the artwork the proof page shows, every style`, { skip }, async () => {
    // At scale 2000 the sheet is a window of half the artwork's width; (500, 300) puts its corner
    // at 0.5 and 0.3 sheets. The same window cut from a twice-as-large whole render must match.
    const W = 600, H = 800, crop = { x: 500, y: 300, scale: 2000 }, { page, close } = await openRef(browser);
    for (const style of STYLES) {
      const part = decodePng(Buffer.from((await draw(style, W, H, crop)).master)), whole = decodePng(Buffer.from((await draw(style, W * 2, H * 2)).master));
      let differ = 0, moved = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const at = (X, Y) => ((Y * W * 2 + X) * 3), p = (y * W + x) * 3, q = at(x + 300, y + 240), z = at(x + 200, y + 240);
        const d = (o) => Math.max(...[0, 1, 2].map((k) => Math.abs(part.data[p + k] - whole.data[o + k])));
        if (d(q) > THRESHOLDS.channel) differ++;
        if (d(z) > THRESHOLDS.channel) moved++;
      }
      assert.ok(differ / (W * H) <= THRESHOLDS.same_max, `${style}: ${(differ / (W * H)).toFixed(4)} differs`);
      assert.ok(moved > differ, `${style}: the check must notice a shifted window`);
    }
    await close();
  });

  test(`[${name}] full size 3600 × 4800: verified, and the same picture as the kept preview, box-downscaled as in REL-005`, { skip: skip || (process.env.MASTER_FULL !== "1" && "set MASTER_FULL=1") }, async (t) => {
    const { page, close } = await openRef(browser);
    for (const style of (process.env.MASTER_STYLES?.split(",") ?? STYLES)) {
      const t0 = Date.now(), r = await draw(style, 3600, 4800), ms = Date.now() - t0;
      const v = await verify(r.master, 3600, 4800);
      assert.equal(v.ok, true, `${style}: ${v.code}`);
      const kept = await renderDown(page, { recipe: { v: 1, points: points.map((q) => q / 65535) }, style, captureT: T, width: 600, height: 800 });
      const m = await compare(page, await boxed(page, decodePng(Buffer.from(r["master"]))), kept.down);
      t.diagnostic(`${style}: ${ms} ms, master ${r.master.length} bytes, preview ${r.preview.length} bytes, against kept preview ${m.diff_ratio.toFixed(4)}, sha256 ${createHash("sha256").update(r.master).digest("hex").slice(0, 12)}`);
      assert.ok(m.diff_ratio <= THRESHOLDS.same_max, `${style}: ${m.diff_ratio}`);
    }
    await close();
  });
}
