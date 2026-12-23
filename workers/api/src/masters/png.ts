/**
 * REL-307 (#53): minimal PNG writer for print masters (CRC-32, chunk
 * framing, zlib via CompressionStream). Used by the mock renderer and the
 * chunk-rewriting step that adds sRGB + pHYs to a canvas export.
 */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const be32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export function chunk(type: string, data: Uint8Array): Uint8Array {
  const t = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  out.set(be32(data.length), 0); out.set(t, 4); out.set(data, 8);
  out.set(be32(crc32([t, data])), 8 + data.length);
  return out;
}
export const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
export function ihdr(w: number, h: number, colourType: 2 | 6 = 2): Uint8Array {
  const d = new Uint8Array(13);
  d.set(be32(w), 0); d.set(be32(h), 4); d[8] = 8; d[9] = colourType;
  return chunk("IHDR", d);
}
/** sRGB perceptual intent. */
export const SRGB_CHUNK = () => chunk("sRGB", new Uint8Array([0]));
/** pHYs at the given dpi (pixels per metre, unit = metre). */
export function physChunk(dpi: number): Uint8Array {
  const ppm = Math.round(dpi / 0.0254);
  const d = new Uint8Array(9); d.set(be32(ppm), 0); d.set(be32(ppm), 4); d[8] = 1;
  return chunk("pHYs", d);
}
export function concat(parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
/**
 * zlib-deflate the rows in ONE write: separate writes may be flushed at
 * different boundaries, which changes the compressed bytes (and the file
 * hash) without changing the pixels.
 */
export async function deflate(rows: Iterable<Uint8Array>): Promise<Uint8Array> {
  const raw = concat([...rows].map((r) => r.slice()));
  const out = new Response(new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate")));
  return new Uint8Array(await out.arrayBuffer());
}
