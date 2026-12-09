/**
 * REL-305 (#46): preview PNG check and clean-up. PNG only, at most 2 MB and
 * 1600 px on the long side. Only IHDR, PLTE, tRNS, sRGB, gAMA, iCCP, IDAT
 * and IEND are kept: text, time, EXIF and every other chunk is dropped, so a
 * device label written into a tEXt chunk never reaches storage.
 */
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_PREVIEW_SIDE = 1600;
const KEEP = new Set(["IHDR", "PLTE", "tRNS", "sRGB", "gAMA", "iCCP", "IDAT", "IEND"]);
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

export class PreviewError extends Error {
  code = "invalid_preview" as const;
  constructor(public reason: string) { super("invalid_preview"); this.name = "PreviewError"; }
}

export interface CleanPreview { png: Uint8Array; width: number; height: number; dropped: string[] }

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

export function cleanPreviewPng(bytes: Uint8Array, claimed?: { width: number; height: number }): CleanPreview {
  if (bytes.length > MAX_PREVIEW_BYTES) throw new PreviewError("too_large");
  if (bytes.length < 8 + 25 + 12 || !SIG.every((v, i) => bytes[i] === v)) throw new PreviewError("not_png");
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  const dropped: string[] = [];
  let o = 8, width = 0, height = 0, sawIhdr = false, sawIdat = false, sawEnd = false;
  while (o + 12 <= bytes.length) {
    const len = u32(bytes, o);
    const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    const end = o + 12 + len;
    if (end > bytes.length) throw new PreviewError("truncated");
    if (!sawIhdr) {
      if (type !== "IHDR" || len !== 13) throw new PreviewError("no_ihdr");
      width = u32(bytes, o + 8); height = u32(bytes, o + 12);
      sawIhdr = true;
    }
    if (type === "IDAT") sawIdat = true;
    if (KEEP.has(type)) parts.push(bytes.subarray(o, end)); else dropped.push(type);
    o = end;
    if (type === "IEND") { sawEnd = true; break; }
  }
  if (!sawIdat || !sawEnd) throw new PreviewError("incomplete");
  if (!width || !height || Math.max(width, height) > MAX_PREVIEW_SIDE) throw new PreviewError("dimensions");
  if (claimed && (claimed.width !== width || claimed.height !== height)) throw new PreviewError("dimensions_mismatch");
  const total = parts.reduce((a, p) => a + p.length, 0);
  const png = new Uint8Array(total);
  let w = 0;
  for (const p of parts) { png.set(p, w); w += p.length; }
  return { png, width, height, dropped };
}

export function decodeBase64(s: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new PreviewError("not_base64");
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
