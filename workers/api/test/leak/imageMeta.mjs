// Image metadata for the leak scan (REL-510b, GeneratedArt/platform#82).
//
// listImageMeta(buf) -> [{ container, type, text }] for every metadata
// block a PNG or JPEG carries: PNG tEXt/zTXt/iTXt (inflated), eXIf, tIME,
// iCCP, and any unknown ancillary chunk; JPEG APP0-APP15 and COM segments.
// The ICC profile is the one block a release image may carry; everything
// else is reported by onlyIccProfile() and scanned as kind "image_meta".

import { inflateSync } from "node:zlib";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Critical and pixel-layout chunks: not metadata.
const PNG_DATA = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT", "pHYs", "bKGD", "hIST", "sPLT", "acTL", "fcTL", "fdAT"]);

function inflateOr(buf) {
  try {
    return inflateSync(buf).toString("latin1");
  } catch {
    return buf.toString("latin1");
  }
}

function pngMeta(buf) {
  const out = [];
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("latin1", o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (!PNG_DATA.has(type)) {
      let text;
      if (type === "tEXt") text = data.toString("latin1");
      else if (type === "zTXt") {
        const nul = data.indexOf(0);
        text = data.toString("latin1", 0, nul) + "\0" + inflateOr(data.subarray(nul + 2));
      } else if (type === "iTXt") {
        // keyword\0 flag method lang\0 translated\0 text
        const k = data.indexOf(0);
        const compressed = data[k + 1] === 1;
        const lang = data.indexOf(0, k + 3);
        const tr = data.indexOf(0, lang + 1);
        const body = data.subarray(tr + 1);
        text = data.toString("utf8", 0, tr) + "\0" + (compressed ? inflateOr(body) : body.toString("utf8"));
      } else if (type === "iCCP") {
        text = data.toString("latin1", 0, data.indexOf(0)); // profile name only
      } else text = data.toString("latin1");
      out.push({ container: "png", type, text });
    }
    if (type === "IEND") break;
    o += 12 + len;
  }
  return out;
}

function jpegMeta(buf) {
  const out = [];
  let o = 2;
  while (o + 4 <= buf.length && buf[o] === 0xff) {
    const marker = buf[o + 1];
    if (marker === 0xd9 || marker === 0xda) break; // EOI / start of scan
    const len = buf.readUInt16BE(o + 2);
    const data = buf.subarray(o + 4, o + 2 + len);
    if (marker >= 0xe0 && marker <= 0xef) {
      const id = data.toString("latin1", 0, Math.max(0, data.indexOf(0)));
      out.push({ container: "jpeg", type: id === "ICC_PROFILE" ? "ICC_PROFILE" : `APP${marker - 0xe0}`, text: data.toString("latin1") });
    } else if (marker === 0xfe) out.push({ container: "jpeg", type: "COM", text: data.toString("latin1") });
    o += 2 + len;
  }
  return out;
}

export function listImageMeta(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) return pngMeta(buf);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return jpegMeta(buf);
  return [];
}

/** True when the image carries no metadata other than an ICC profile (JFIF APP0 tolerated). */
export function onlyIccProfile(buf) {
  return listImageMeta(buf).every((m) => m.type === "iCCP" || m.type === "ICC_PROFILE" || (m.type === "APP0" && m.text.startsWith("JFIF")));
}

/** A scan capture of every metadata block's text. */
export function imageMetaCapture(name, buf) {
  return { name, kind: "image_meta", content: listImageMeta(buf).map((m) => `${m.type}\t${m.text}`).join("\n") };
}
