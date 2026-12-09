#!/usr/bin/env node
// Lists the chunks of a PNG file: type, length, and decoded content for the
// colour and text chunks (IHDR, gAMA, cHRM, sRGB, iCCP, pHYs, tEXt, iTXt).
// Usage: node png_chunks.mjs file.png [--json]
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export function pngChunks(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => buf[i] === b)) throw new Error("not a PNG");
  const out = [];
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString("latin1", o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    const c = { type, length: len };
    if (type === "IHDR") Object.assign(c, { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bit_depth: data[8], colour_type: data[9], interlace: data[12] });
    if (type === "gAMA") c.gamma = data.readUInt32BE(0) / 100000;
    if (type === "sRGB") c.rendering_intent = data[0];
    if (type === "pHYs") Object.assign(c, { ppu_x: data.readUInt32BE(0), ppu_y: data.readUInt32BE(4), unit: data[8] === 1 ? "metre" : "unknown", dpi_x: data[8] === 1 ? Math.round(data.readUInt32BE(0) * 0.0254) : null });
    if (type === "cHRM") c.chrm = Array.from({ length: 8 }, (_, i) => data.readUInt32BE(i * 4) / 100000);
    if (type === "iCCP") { const z = data.indexOf(0); c.profile_name = data.toString("latin1", 0, z); try { c.profile_bytes = inflateSync(data.subarray(z + 2)).length; } catch { c.profile_bytes = null; } }
    if (type === "tEXt") { const z = data.indexOf(0); c.keyword = data.toString("latin1", 0, z); c.text = data.toString("latin1", z + 1); }
    if (type === "iTXt") { const z = data.indexOf(0); c.keyword = data.toString("utf8", 0, z); }
    out.push(c);
    o += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) { console.error("usage: png_chunks.mjs file.png [--json]"); process.exit(2); }
  const chunks = pngChunks(readFileSync(file));
  if (process.argv.includes("--json")) console.log(JSON.stringify(chunks, null, 2));
  else {
    const idat = chunks.filter((c) => c.type === "IDAT");
    for (const c of chunks.filter((c) => c.type !== "IDAT")) console.log(c.type.padEnd(5), JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k]) => k !== "type"))));
    console.log(`IDAT  ${idat.length} chunks, ${idat.reduce((a, c) => a + c.length, 0)} bytes`);
  }
}
