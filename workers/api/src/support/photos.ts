// REL-507 (#85): support photos. The type is decided by magic bytes; the
// size cap is enforced while reading the stream, before buffering more
// than the cap plus one chunk. Metadata is removed without decoding:
//   JPEG: APP1 (EXIF, XMP), APP13 (IPTC/Photoshop) and COM segments;
//   PNG: tEXt, iTXt, zTXt, eXIf and tIME chunks.
// The browser also re-encodes before upload (S05 client); the server does
// not rely on it.

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export type PhotoType = "image/jpeg" | "image/png";

export class PhotoError extends Error {
  constructor(readonly code: "too_large" | "unsupported_type" | "corrupt") {
    super(code);
  }
}

// Reads at most `cap` bytes; throws too_large as soon as the stream passes
// it. Returns the bytes and how many were read (for the test's cap check).
export async function readCapped(body: ReadableStream<Uint8Array> | null, cap = MAX_PHOTO_BYTES): Promise<{ bytes: Uint8Array; read: number }> {
  if (!body) throw new PhotoError("corrupt");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.byteLength;
    if (read > cap) {
      await reader.cancel().catch(() => {});
      throw Object.assign(new PhotoError("too_large"), { read });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(read);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return { bytes: out, read };
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export function sniff(b: Uint8Array): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && PNG_SIG.every((x, i) => b[i] === x)) return "image/png";
  return null;
}

const DROP_JPEG = new Set([0xe1, 0xed, 0xfe]); // APP1, APP13, COM

export function stripJpeg(b: Uint8Array): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new PhotoError("corrupt");
    while (b[i] === 0xff) i++; // fill bytes
    const marker = b[i++];
    if (marker === undefined) throw new PhotoError("corrupt");
    if (marker === 0xd9) {
      out.push(0xff, 0xd9);
      return Uint8Array.from(out);
    }
    if (marker === 0xda) {
      // Start of scan: copy its header, then the entropy-coded bytes up to the
      // next real marker (FF00 is a stuffed byte, FFD0-FFD7 are restarts). A
      // progressive file has more segments after it, so the loop goes on;
      // nothing after EOI is kept.
      if (i + 1 >= b.length) throw new PhotoError("corrupt");
      const head = (b[i] << 8) | b[i + 1];
      if (head < 2 || i + head > b.length) throw new PhotoError("corrupt");
      out.push(0xff, 0xda);
      let k = i;
      for (; k < i + head; k++) out.push(b[k]);
      while (k < b.length && !(b[k] === 0xff && b[k + 1] !== 0x00 && b[k + 1] !== 0xff && !(b[k + 1] >= 0xd0 && b[k + 1] <= 0xd7))) out.push(b[k++]);
      if (k >= b.length) {
        out.push(0xff, 0xd9); // no end marker in the file: close it
        return Uint8Array.from(out);
      }
      i = k;
      continue;
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      out.push(0xff, marker);
      continue;
    }
    if (i + 1 >= b.length) throw new PhotoError("corrupt");
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) throw new PhotoError("corrupt");
    if (!DROP_JPEG.has(marker)) {
      out.push(0xff, marker);
      for (let k = i; k < i + len; k++) out.push(b[k]);
    }
    i += len;
  }
  throw new PhotoError("corrupt");
}

const DROP_PNG = new Set(["tEXt", "iTXt", "zTXt", "eXIf", "tIME"]);

export function stripPng(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let sawEnd = false;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    const end = i + 12 + len;
    if (end > b.length) throw new PhotoError("corrupt");
    if (!DROP_PNG.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) throw new PhotoError("corrupt");
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

export function cleanPhoto(b: Uint8Array): { type: PhotoType; bytes: Uint8Array } {
  const type = sniff(b);
  if (!type) throw new PhotoError("unsupported_type");
  return { type, bytes: type === "image/jpeg" ? stripJpeg(b) : stripPng(b) };
}
