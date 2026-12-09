#!/usr/bin/env node
// Minimal PNG decode/encode for masters (8-bit, non-interlaced, RGB/RGBA).
//
//  decodePng(buf)            → { width, height, channels, data }  (unfiltered)
//  pixelSha256(buf)          → sha256 over decoded RGBA, independent of the encoder
//  toPrintMaster(buf, {dpi}) → RGB PNG (alpha flattened on paper #FAFAF7 —
//                              canvas output is opaque, so this is lossless for
//                              engine renders), with sRGB and pHYs chunks
//
// CLI: node png_master.mjs in.png out.png [--dpi 300]
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { inflateSync, deflateSync } from "node:zlib";

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error("not a PNG");
  let o = 8, ihdr, idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString("latin1", o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], ctype: data[9], interlace: data[12] };
    if (type === "IDAT") idat.push(data);
    o += 12 + len;
    if (type === "IEND") break;
  }
  if (!ihdr || ihdr.depth !== 8 || ihdr.interlace !== 0 || ![2, 6].includes(ihdr.ctype)) throw new Error("only 8-bit non-interlaced RGB/RGBA is supported");
  const ch = ihdr.ctype === 6 ? 4 : 3, stride = ihdr.width * ch;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(ihdr.height * stride);
  for (let y = 0; y < ihdr.height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[dst + x - ch] : 0, b = y ? out[dst - stride + x] : 0, c = x >= ch && y ? out[dst - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[dst + x] = v & 0xff;
    }
  }
  return { width: ihdr.width, height: ihdr.height, channels: ch, data: out };
}

export function toRgba(img) {
  if (img.channels === 4) return img.data;
  const out = Buffer.alloc(img.width * img.height * 4);
  for (let i = 0, j = 0; i < img.data.length; i += 3, j += 4) { out[j] = img.data[i]; out[j + 1] = img.data[i + 1]; out[j + 2] = img.data[i + 2]; out[j + 3] = 255; }
  return out;
}

export const pixelSha256 = (buf) => createHash("sha256").update(toRgba(decodePng(buf))).digest("hex");
export const fileSha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function encodePngRgb(width, height, rgb, { dpi = 300 } = {}) {
  const stride = width * 3, raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const ppm = Math.round(dpi / 0.0254), phys = Buffer.alloc(9); phys.writeUInt32BE(ppm, 0); phys.writeUInt32BE(ppm, 4); phys[8] = 1;
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("sRGB", Buffer.from([0])), chunk("pHYs", phys), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** RGBA canvas PNG → RGB print master; reports alpha that was not opaque. */
export function toPrintMaster(buf, { dpi = 300 } = {}) {
  const img = decodePng(buf);
  const rgba = toRgba(img), n = img.width * img.height, rgb = Buffer.alloc(n * 3);
  const paper = [0xfa, 0xfa, 0xf7];
  let translucent = 0;
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (a !== 255) translucent++;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round((rgba[i * 4 + k] * a + paper[k] * (255 - a)) / 255);
  }
  return { png: encodePngRgb(img.width, img.height, rgb, { dpi }), translucent_pixels: translucent, width: img.width, height: img.height };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [inp, out] = process.argv.slice(2);
  if (!inp || !out) { console.error("usage: png_master.mjs in.png out.png [--dpi 300]"); process.exit(2); }
  const dpiArg = process.argv.indexOf("--dpi");
  const src = readFileSync(inp);
  const m = toPrintMaster(src, { dpi: dpiArg > 0 ? Number(process.argv[dpiArg + 1]) : 300 });
  writeFileSync(out, m.png);
  const same = pixelSha256(m.png) === pixelSha256(src);
  console.log(JSON.stringify({ in_bytes: src.length, out_bytes: m.png.length, translucent_pixels: m.translucent_pixels, pixels_unchanged: same, sha256_pixels: pixelSha256(m.png), sha256_file: fileSha256(m.png) }));
}
