#!/usr/bin/env node
// REL-411 (#83): the calibration sheet that is printed next to the synthetic
// artwork. Drawn at the variant's own size, so what is measured on paper is
// what a customer's master goes through.
//
//   node scripts/make_calibration_sheet.mjs --variant var_giclee_30x40 --out /tmp/calibration.png [--catalog catalog/catalog.staging.json]
//
// Needs Playwright's Chromium. Contacts nothing. The artwork file itself comes
// from the master renderer (#53) with the fixed-seed synthetic piece.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Runs in the page. `k` is pixels per millimetre. */
function draw({ w, h, mmW }) {
  const k = w / mmW, c = Object.assign(document.createElement("canvas"), { width: w, height: h }), x = c.getContext("2d");
  const mm = (v) => Math.round(v * k), rect = (l, t, a, b, f) => { x.fillStyle = f; x.fillRect(l, t, a, b); };
  const text = (s, l, t, pt) => { x.fillStyle = "#000"; x.font = `${(pt * 25.4 * k) / 72}px sans-serif`; x.fillText(s, l, t); };
  rect(0, 0, w, h, "#fff");
  const frame = (inset, px) => { rect(inset, inset, w - 2 * inset, px, "#000"); rect(inset, h - inset - px, w - 2 * inset, px, "#000"); rect(inset, inset, px, h - 2 * inset, "#000"); rect(w - inset - px, inset, px, h - 2 * inset, "#000"); };
  frame(0, 1); // the trim edge
  frame(mm(3), 2);
  frame(mm(5), 2);
  for (const [l, t] of [[8, 8], [mmW - 18, 8], [8, h / k - 18], [mmW - 18, h / k - 18]]) { rect(mm(l + 5) - 1, mm(t), 3, mm(10), "#000"); rect(mm(l), mm(t + 5) - 1, mm(10), 3, "#000"); }
  const L = mm(25);
  let y = mm(30);
  text("Calibration sheet. Lines at the trim edge, 3 mm and 5 mm.", L, y, 10);
  y += mm(10); rect(L, y, mm(100), mm(2), "#000"); text("100 mm", L, y + mm(7), 8);
  rect(w - mm(30), mm(40), mm(2), mm(100), "#000"); text("100 mm", w - mm(45), mm(146), 8);
  y += mm(18);
  rect(L - 2, y - 2, mm(189) + 4, mm(20) + 4, "#000"); // so that the white step has an edge
  for (let i = 0; i < 21; i++) { const g = Math.round((i * 255) / 20); rect(L + mm(i * 9), y, mm(9), mm(20), `rgb(${g},${g},${g})`); text(String(i + 1), L + mm(i * 9 + 3), y + mm(25), 6); }
  y += mm(38);
  ["#f00", "#0f0", "#00f", "#0ff", "#f0f", "#ff0", "#000", "#808080"].forEach((f, i) => { rect(L + mm(i * 22), y, mm(20), mm(20), f); text(f, L + mm(i * 22), y + mm(25), 8); });
  y += mm(40);
  [1, 2, 4].forEach((n, i) => {
    const l = L + mm(i * 50);
    for (let j = 0; j < mm(20); j += 2 * n) { rect(l + j, y, n, mm(20), "#000"); rect(l + mm(22), y + j, mm(20), n, "#000"); }
    text(`${n} px`, l, y + mm(26), 8);
  });
  y += mm(40);
  for (const pt of [6, 8, 10]) { text(`${pt} pt  The quick brown fox jumps over the lazy dog 0123456789`, L, y, pt); y += mm(7); }
  return c.toDataURL("image/png").split(",")[1];
}

/** A PNG that passes the master contract, and its sha256. */
export async function calibrationSheet(variant, chromium) {
  const { master_px_w: w, master_px_h: h, sheet_w_mm: mmW, sheet_h_mm: mmH } = variant;
  if (!mmW || !mmH) throw new Error("the variant has no sheet size");
  const { build } = await import("esbuild");
  const dir = mkdtempSync(join(tmpdir(), "ga-cal-"));
  const browser = await chromium.launch();
  try {
    await build({ stdin: { contents: `export * from "./src/masters/png"; export { verifyMasterStream } from "./src/masters/verify";`, resolveDir: API, loader: "ts" }, bundle: true, format: "esm", platform: "node", outfile: join(dir, "png.mjs"), logLevel: "silent" });
    const P = await import(pathToFileURL(join(dir, "png.mjs")).href);
    const raw = new Uint8Array(Buffer.from(await (await browser.newPage()).evaluate(draw, { w, h, mmW }), "base64"));
    const keep = [];
    for (let i = 8; i < raw.length;) {
      const len = new DataView(raw.buffer, raw.byteOffset + i).getUint32(0), type = String.fromCharCode(...raw.subarray(i + 4, i + 8));
      if (["IHDR", "IDAT", "IEND"].includes(type)) keep.push(raw.subarray(i, i + 12 + len));
      if (type === "IHDR") keep.push(P.SRGB_CHUNK(), P.physChunk((w / mmW) * 25.4));
      i += 12 + len;
    }
    const png = P.concat([P.PNG_SIG, ...keep]);
    const r = await P.verifyMasterStream(new Blob([png]).stream(), { width: w, height: h });
    if (!r.ok) throw new Error(`the sheet is not a valid master (${r.code})`);
    return { png, sha256: createHash("sha256").update(png).digest("hex") };
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opt = (f) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : undefined; };
  const out = opt("--out"), id = opt("--variant");
  const variant = JSON.parse(readFileSync(resolve(opt("--catalog") ?? join(API, "catalog", "catalog.staging.json")), "utf8")).variants.find((v) => v.id === id);
  if (!out || !variant) { console.error("make_calibration_sheet: give --out and a --variant of the catalogue file"); process.exit(2); }
  const { png, sha256 } = await calibrationSheet(variant, createRequire(import.meta.url)("playwright").chromium);
  writeFileSync(resolve(out), png);
  console.log(`${sha256}  ${out}  ${variant.master_px_w} x ${variant.master_px_h}`);
}
