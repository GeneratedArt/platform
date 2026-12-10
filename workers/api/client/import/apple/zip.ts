/**
 * ZIP access for an Apple Health export (REL-209b, #75). Ported from the REL-209a (#30)
 * inspector. Only two kinds of byte range are ever read: the end of the file and the central
 * directory, then the one main entry. Everything goes through Blob.slice; the archive is
 * never read whole (no File.text, no whole-file arrayBuffer).
 *
 * The entry name is the layout reported by third parties (grade B/C) and used by the
 * synthetic generator. It stays unverified until the owner's own run on #30.
 */
export class AppleError extends Error {
  constructor(public code: "unreadable" | "nosignal" | "applelarge" | "cancelled", public detail = "") {
    super(code);
  }
}

export interface ZipEntry { name: string; method: number; csize: number; usize: number; offset: number; dir: boolean }

/** Main export entry: `<folder>/export.xml` (any top folder name, any letter case). */
export const MAIN_ENTRY = /^[^/]+\/export\.xml$/i;

const dv = (u8: Uint8Array) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));

async function bytes(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

/** The central directory, ZIP64 aware. Any structural problem is `unreadable`. */
export async function readDirectory(blob: Blob): Promise<{ entries: ZipEntry[]; zip64: boolean }> {
  const size = blob.size;
  if (size < 22) throw new AppleError("unreadable", "not_zip");
  // Without an archive comment the end record is the last 22 bytes, with the ZIP64 locator
  // just before it: read those 42 bytes first, and scan the last 64 KiB only if that fails.
  let tail = await bytes(blob, Math.max(0, size - 42), size);
  let t = dv(tail);
  let eocd = tail.length >= 22 && t.getUint32(tail.length - 22, true) === 0x06054b50 ? tail.length - 22 : -1;
  if (eocd < 0) {
    tail = await bytes(blob, Math.max(0, size - 65557), size);
    t = dv(tail);
    for (let i = tail.length - 22; i >= 0; i--) if (t.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new AppleError("unreadable", "not_zip");
  let count = t.getUint16(eocd + 10, true);
  let cdSize = t.getUint32(eocd + 12, true);
  let cdOff = t.getUint32(eocd + 16, true);
  let zip64 = false;
  if (eocd >= 20 && t.getUint32(eocd - 20, true) === 0x07064b50) {
    zip64 = true;
    const e64off = u64(t, eocd - 20 + 8);
    if (e64off + 56 > size) throw new AppleError("unreadable", "truncated");
    const e = dv(await bytes(blob, e64off, e64off + 56));
    if (e.getUint32(0, true) !== 0x06064b50) throw new AppleError("unreadable", "bad_zip64");
    count = u64(e, 32);
    cdSize = u64(e, 40);
    cdOff = u64(e, 48);
  }
  if (cdOff + cdSize > size) throw new AppleError("unreadable", "truncated");
  const cd = await bytes(blob, cdOff, cdOff + cdSize);
  const c = dv(cd);
  const entries: ZipEntry[] = [];
  const dec = new TextDecoder();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || c.getUint32(p, true) !== 0x02014b50) throw new AppleError("unreadable", "bad_directory");
    const method = c.getUint16(p + 10, true);
    let csize = c.getUint32(p + 20, true);
    let usize = c.getUint32(p + 24, true);
    const nlen = c.getUint16(p + 28, true), xlen = c.getUint16(p + 30, true), klen = c.getUint16(p + 32, true);
    let off = c.getUint32(p + 42, true);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = c.getUint16(x, true), len = c.getUint16(x + 2, true);
      if (id === 1) {
        zip64 = true;
        let q = x + 4;
        if (usize === 0xffffffff) { usize = u64(c, q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(c, q); q += 8; }
        if (off === 0xffffffff) { off = u64(c, q); q += 8; }
      }
      x += 4 + len;
    }
    entries.push({ name, method, csize, usize, offset: off, dir: name.endsWith("/") });
    p = xend + klen;
  }
  return { entries, zip64 };
}

export function mainEntry(entries: ZipEntry[]): ZipEntry {
  const e = entries.find((x) => !x.dir && MAIN_ENTRY.test(x.name));
  if (!e) throw new AppleError("unreadable", "no_main_entry");
  return e;
}

/** A decompressed stream of one entry; reads only that entry's byte range. */
export async function entryStream(blob: Blob, e: ZipEntry): Promise<ReadableStream<Uint8Array>> {
  if (e.offset + 30 > blob.size) throw new AppleError("unreadable", "truncated");
  const h = dv(await bytes(blob, e.offset, e.offset + 30));
  if (h.getUint32(0, true) !== 0x04034b50) throw new AppleError("unreadable", "bad_local_header");
  const start = e.offset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  if (start + e.csize > blob.size) throw new AppleError("unreadable", "truncated");
  const raw = blob.slice(start, start + e.csize).stream() as ReadableStream<Uint8Array>;
  if (e.method === 0) return raw;
  if (e.method === 8) return raw.pipeThrough(new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  throw new AppleError("unreadable", "unsupported_compression");
}
