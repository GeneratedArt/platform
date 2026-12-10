/**
 * REL-307 (#53): streaming master verifier. Reads the PNG chunk by chunk
 * and hashes every byte; never decodes pixels, so a 50 MB master never
 * sits in memory as an image.
 *
 * File contract (REL-005 #29 proposal, SUP-5 grade B):
 *   PNG, IHDR first, exact width × height, 8 bits, colour type 2 (RGB) or
 *   6 (RGBA), sRGB signalled by an sRGB or iCCP chunk before the first
 *   IDAT, and no chunk outside IHDR, sRGB, iCCP, gAMA, cHRM, pHYs, IDAT,
 *   IEND: no tEXt, iTXt, zTXt, eXIf, tIME or other metadata. Nothing after IEND.
 */
export type VerifyCode =
  | "not_png" | "no_ihdr" | "wrong_size" | "wrong_depth" | "wrong_colour_type" | "no_srgb"
  | "forbidden_chunk" | "truncated" | "trailing_bytes" | "no_idat";

export interface VerifyResult { ok: boolean; code?: VerifyCode; chunk?: string; sha256: string; bytes: number; width?: number; height?: number }

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
export const ALLOWED_MASTER_CHUNKS = new Set(["IHDR", "sRGB", "iCCP", "gAMA", "cHRM", "pHYs", "IDAT", "IEND"]);

/** Incremental SHA-256: crypto.DigestStream on Workers, buffered elsewhere (tests). */
function hasher() {
  const DS = (crypto as unknown as { DigestStream?: new (alg: string) => WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> } }).DigestStream;
  if (DS) {
    const ds = new DS("SHA-256");
    const w = ds.getWriter();
    return { update: (b: Uint8Array) => w.write(b), done: async () => { await w.close(); return ds.digest; } };
  }
  const parts: Uint8Array[] = [];
  return {
    update: async (b: Uint8Array) => { parts.push(b.slice()); },
    done: async () => {
      const n = parts.reduce((a, p) => a + p.length, 0), all = new Uint8Array(n);
      let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      return crypto.subtle.digest("SHA-256", all);
    },
  };
}
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

export async function verifyMasterStream(stream: ReadableStream<Uint8Array>, want: { width: number; height: number }): Promise<VerifyResult> {
  const h = hasher();
  const reader = stream.getReader();
  // Parser state. `pending` holds bytes of a header (signature, chunk
  // header or IHDR body) still being collected; `skip` counts body+CRC
  // bytes of the current non-IHDR chunk still to pass over.
  let pending = new Uint8Array(0);
  let need = 8, skip = 0, bytes = 0;
  const st = { stage: "sig" as "sig" | "head" | "ihdr" | "skip" | "after" };
  let type = "", sawIhdr = false, sawSrgb = false, sawIdat = false, sawEnd = false;
  let width = 0, height = 0;
  let fail: { code: VerifyCode; chunk?: string } | null = null;

  const endChunk = () => {
    if (type === "sRGB" || type === "iCCP") sawSrgb = true;
    if (type === "IDAT") sawIdat = true;
    if (type === "IEND") { sawEnd = true; st.stage = "after"; } else { st.stage = "head"; need = 8; }
  };
  const onHeader = (b: Uint8Array) => {
    if (st.stage === "sig") {
      if (!SIG.every((v, i) => b[i] === v)) { fail = { code: "not_png" }; return; }
      st.stage = "head"; need = 8; return;
    }
    if (st.stage === "head") {
      const len = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      type = String.fromCharCode(b[4], b[5], b[6], b[7]);
      if (!sawIhdr && type !== "IHDR") { fail = { code: "no_ihdr" }; return; }
      if (sawIhdr && type === "IHDR") { fail = { code: "forbidden_chunk", chunk: "IHDR" }; return; }
      if (!ALLOWED_MASTER_CHUNKS.has(type)) { fail = { code: "forbidden_chunk", chunk: type.replace(/[^A-Za-z]/g, "?") }; return; }
      if (type === "IDAT" && !sawSrgb) { fail = { code: "no_srgb" }; return; }
      if (type === "IHDR") {
        if (len !== 13) { fail = { code: "no_ihdr" }; return; }
        st.stage = "ihdr"; need = 17; return;
      }
      st.stage = "skip"; skip = len + 4;
      if (skip === 0) endChunk();
      return;
    }
    if (st.stage === "ihdr") {
      width = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      height = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0;
      sawIhdr = true;
      if (width !== want.width || height !== want.height) fail = { code: "wrong_size" };
      else if (b[8] !== 8) fail = { code: "wrong_depth" };
      else if (b[9] !== 2 && b[9] !== 6) fail = { code: "wrong_colour_type" };
      else endChunk();
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (value && value.length) {
      await h.update(value);
      bytes += value.length;
      let i = 0;
      while (!fail && i < value.length) {
        if (st.stage === "after") { fail = { code: "trailing_bytes" }; break; }
        if (st.stage === "skip") {
          const n = Math.min(skip, value.length - i);
          i += n; skip -= n;
          if (skip === 0) endChunk();
          continue;
        }
        const n = Math.min(need - pending.length, value.length - i);
        const merged = new Uint8Array(pending.length + n);
        merged.set(pending); merged.set(value.subarray(i, i + n), pending.length);
        pending = merged; i += n;
        if (pending.length === need) { const b = pending; pending = new Uint8Array(0); onHeader(b); }
      }
    }
    if (done) break;
  }
  const sha256 = hex(await h.done());
  const f = fail as { code: VerifyCode; chunk?: string } | null;
  if (f) return { ok: false, ...f, sha256, bytes, width, height };
  if (!sawEnd) return { ok: false, code: st.stage === "sig" && bytes < 8 ? "not_png" : "truncated", sha256, bytes, width, height };
  if (!sawIdat) return { ok: false, code: "no_idat", sha256, bytes, width, height };
  return { ok: true, sha256, bytes, width, height };
}
