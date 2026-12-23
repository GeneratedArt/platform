/**
 * The library's small copy of a kept preview (#96): JPEG, at most 400 px
 * wide. A preview is a PNG of up to 2 MB, and a library page lists twenty.
 *
 * Made from the stored preview the first time it is asked for, so pieces kept
 * before this existed get one too. Only pixels are carried over. It lives at
 * `smallPreviewKey` and goes with its piece (delete.ts).
 */
import encodeJpeg from "jpeg-js/lib/encoder";
import type { Env } from "../../types";
import { isKept, previewKey, smallPreviewKey } from "../../db/consumer/pieces";
import { MAX_PREVIEW_SIDE } from "./png";

export const SMALL_WIDTH = 400;
const QUALITY = 80;
/** A preview no larger than this is sent as it is: a copy would save little or nothing. */
export const SMALL_ENOUGH = 100_000;

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Inflate to exactly `size` bytes; null when the data is damaged, shorter or longer. */
async function inflateExactly(parts: Uint8Array[], size: number): Promise<Uint8Array | null> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob(parts as Uint8Array<ArrayBuffer>[]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return at === size ? out : null;
      if (at + value.length > size) { await reader.cancel().catch(() => undefined); return null; }
      out.set(value, at);
      at += value.length;
    }
  } catch { return null; }
}

/**
 * RGB pixels of an 8-bit RGB or RGBA PNG without interlacing, which is what a
 * canvas writes; null for any other. Transparency is laid over white.
 */
export async function decodePng(png: Uint8Array): Promise<{ rgb: Uint8Array; width: number; height: number } | null> {
  if (png.length < 33) return null;
  const width = u32(png, 16), height = u32(png, 20);
  const bpp = png[25] === 2 ? 3 : png[25] === 6 ? 4 : 0;
  if (png[24] !== 8 || !bpp || png[28] !== 0 || !width || !height || Math.max(width, height) > MAX_PREVIEW_SIDE) return null;
  const idat: Uint8Array[] = [];
  for (let o = 8; o + 12 <= png.length; o += 12 + u32(png, o)) {
    if (String.fromCharCode(...png.subarray(o + 4, o + 8)) === "IDAT") idat.push(png.subarray(o + 8, o + 8 + u32(png, o)));
  }
  const stride = width * bpp;
  const raw = await inflateExactly(idat, (stride + 1) * height);
  if (!raw) return null;
  const rgb = new Uint8Array(width * height * 3);
  let prev: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), filter = raw[start], row = raw.subarray(start + 1, start + 1 + stride);
    if (filter > 4) return null;
    for (let i = 0; filter && i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let add = filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
      if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] += add;
    }
    for (let x = 0, i = 0, o = y * width * 3; x < width; x++, i += bpp, o += 3) {
      const alpha = bpp === 4 ? row[i + 3] : 255;
      for (let k = 0; k < 3; k++) rgb[o + k] = alpha === 255 ? row[i + k] : Math.round((row[i + k] * alpha + 255 * (255 - alpha)) / 255);
    }
    prev = row;
  }
  return { rgb, width, height };
}

/** Averages `lines` lines of `from` RGB pixels down to `to` pixels each and
 *  returns them turned on their side, so that two calls shrink both ways. */
function shrink(src: ArrayLike<number>, from: number, to: number, lines: number): Float32Array {
  const out = new Float32Array(to * lines * 3), step = from / to;
  for (let i = 0; i < to; i++) {
    const lo = i * step, hi = Math.min(from, lo + step);
    for (let s = Math.floor(lo); s < hi; s++) {
      const share = (Math.min(hi, s + 1) - Math.max(lo, s)) / (hi - lo);
      for (let l = 0, a = s * 3, o = i * lines * 3; l < lines; l++, a += from * 3, o += 3) {
        out[o] += src[a] * share; out[o + 1] += src[a + 1] * share; out[o + 2] += src[a + 2] * share;
      }
    }
  }
  return out;
}

/** The small JPEG of a preview, or null when the PNG cannot be read. */
export async function makeSmall(png: Uint8Array): Promise<Uint8Array | null> {
  const src = await decodePng(png);
  if (!src) return null;
  const width = Math.min(SMALL_WIDTH, src.width), height = Math.max(1, Math.round((src.height * width) / src.width));
  const rgb = shrink(shrink(src.rgb, src.width, width, src.height), src.height, height, width);
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0, o = 0; o < data.length; i += 3, o += 4) {
    data[o] = Math.round(rgb[i]); data[o + 1] = Math.round(rgb[i + 1]); data[o + 2] = Math.round(rgb[i + 2]);
  }
  return encodeJpeg({ data, width, height }, QUALITY).data;
}

/**
 * The stored small copy of a kept piece, made and stored if it is missing.
 * Null when the preview is missing, small enough already or unreadable: the
 * caller then sends the preview itself.
 */
export async function smallPreview(env: Env, pieceId: string): Promise<Uint8Array | null> {
  const bucket = env.CONSUMER_BUCKET!, key = smallPreviewKey(pieceId);
  const stored = await bucket.get(key);
  if (stored) return new Uint8Array(await stored.arrayBuffer());
  const preview = await bucket.get(previewKey(pieceId));
  if (!preview || preview.size <= SMALL_ENOUGH) return null;
  const small = await makeSmall(new Uint8Array(await preview.arrayBuffer()));
  if (!small) return null;
  try { await bucket.put(key, small, { httpMetadata: { contentType: "image/jpeg" } }); } catch { return small; } // stored next time
  // The piece may have been deleted while this was being made. A deletion
  // marks the row before it removes the objects, so if the row still reads as
  // kept here, the deletion is yet to come and will find this copy.
  if (!(await isKept(env.CONSUMER_DB!, pieceId))) { await bucket.delete(key); return null; }
  return small;
}
