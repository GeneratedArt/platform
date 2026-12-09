// Leak scanner (REL-510a, GeneratedArt/platform#40).
//
// scan(captures) -> findings. A capture is
//   { name, kind, content }  with kind one of KINDS and content a string or Buffer.
// Every sentinel is searched in every encoding a value could take on its way
// out: plain text, rounded decimals, JSON number arrays, hex, base64 and
// base64url of its bytes (at every byte alignment, so a sentinel inside a
// larger encoded blob is still found), and for the window epoch also its
// leading digits, ISO date and clock time.

import {
  SAMPLE_VALUE,
  RECIPE_FRAGMENT,
  WINDOW_START,
  DEVICE_LABEL,
  PROVIDER_LABEL,
  RESERVED,
} from "./sentinels.mjs";

export const KINDS = ["log", "http_out", "d1_dump", "r2_list", "r2_object", "mail", "analytics", "workflow", "url", "filename", "kv_list"];

const b64 = (buf) => Buffer.from(buf).toString("base64");
const b64url = (buf) => Buffer.from(buf).toString("base64url");

// Base64 of `bytes` as it would appear inside a longer encoded string: for
// each of the three alignments, encode with 0-2 leading filler bytes and keep
// only the characters that depend on the sentinel bytes alone.
export function base64Needles(bytes, url = false) {
  const enc = url ? b64url : b64;
  const out = [];
  for (let pad = 0; pad < 3; pad++) {
    const buf = Buffer.concat([Buffer.alloc(pad, 0), Buffer.from(bytes)]);
    let s = enc(buf).replace(/=+$/, "");
    const lead = Math.ceil((pad * 4) / 3); // chars touched by filler
    const total = buf.length;
    const tailBytes = total % 3; // a partial trailing group depends on what follows
    const trail = tailBytes ? tailBytes + 1 : 0;
    s = s.slice(lead, s.length - trail);
    if (s.length >= 6) out.push(s);
  }
  return out;
}

function u16(points, littleEndian) {
  const b = Buffer.alloc(points.length * 2);
  points.forEach((p, i) => (littleEndian ? b.writeUInt16LE(p, i * 2) : b.writeUInt16BE(p, i * 2)));
  return b;
}

// needle sets per sentinel: [{encoding, test(text) -> boolean}]
function textNeedles(label, str, { caseInsensitive = false } = {}) {
  const bytes = Buffer.from(str, "utf8");
  const ci = (s) => (caseInsensitive ? s.toLowerCase() : s);
  const list = [
    { encoding: "plain", needle: str, ci: caseInsensitive },
    { encoding: "url-encoded", needle: encodeURIComponent(str), ci: caseInsensitive },
    { encoding: "hex", needle: bytes.toString("hex"), ci: true },
    ...base64Needles(bytes).map((n) => ({ encoding: "base64", needle: n })),
    ...base64Needles(bytes, true).map((n) => ({ encoding: "base64url", needle: n })),
  ];
  return dedupe(list).map((x) => ({ sentinel: label, ...x, ci: x.ci || false, _n: ci(x.needle) }));
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((x) => {
    const k = x.needle; // one finding per distinct needle (url-encoding of a plain label is itself)
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function numberNeedles() {
  const out = [];
  const s = String(SAMPLE_VALUE);
  out.push({ encoding: "plain", needle: s, numeric: true });
  for (let d = 2; d <= 6; d++) out.push({ encoding: `decimal_${d}`, needle: SAMPLE_VALUE.toFixed(d), numeric: true });
  const f64le = Buffer.alloc(8);
  f64le.writeDoubleLE(SAMPLE_VALUE);
  const f64be = Buffer.alloc(8);
  f64be.writeDoubleBE(SAMPLE_VALUE);
  for (const [name, buf] of [["f64le", f64le], ["f64be", f64be]]) {
    out.push({ encoding: `hex_${name}`, needle: buf.toString("hex"), ci: true });
    for (const n of base64Needles(buf)) out.push({ encoding: `base64_${name}`, needle: n });
  }
  return dedupe(out).map((x) => ({ sentinel: "sample_value", ...x }));
}

function recipeNeedles() {
  const out = [{ encoding: "json_array", needle: RECIPE_FRAGMENT.join(","), normalizeWhitespace: true }];
  for (const [name, le] of [["u16le", true], ["u16be", false]]) {
    const buf = u16(RECIPE_FRAGMENT, le);
    out.push({ encoding: `hex_${name}`, needle: buf.toString("hex"), ci: true });
    for (const n of base64Needles(buf)) out.push({ encoding: `base64_${name}`, needle: n });
    for (const n of base64Needles(buf, true)) out.push({ encoding: `base64url_${name}`, needle: n });
  }
  return dedupe(out).map((x) => ({ sentinel: "recipe_fragment", ...x }));
}

function epochNeedles() {
  const iso = new Date(WINDOW_START * 1000).toISOString(); // 2009-02-13T23:31:30.000Z
  const out = [
    { encoding: "plain", needle: String(WINDOW_START), numeric: true },
    { encoding: "ms", needle: String(WINDOW_START * 1000), numeric: true },
    { encoding: "leading_7_digits", needle: String(WINDOW_START).slice(0, 7), numeric: true },
    { encoding: "iso_date", needle: iso.slice(0, 10) },
    // 23:31 inside a timestamp of another date (a log line's own ts, a
    // created_at of today) is not the window; anywhere else it is.
    { encoding: "clock_time", needle: iso.slice(11, 16), guard: (hay, at) => !/(\d{4}-\d{2}-\d{2})[T ]$/.test(hay.slice(Math.max(0, at - 11), at)) || hay.slice(at - 11, at - 1) === iso.slice(0, 10) },
  ];
  const be = Buffer.alloc(4);
  be.writeUInt32BE(WINDOW_START);
  out.push({ encoding: "hex_u32be", needle: be.toString("hex"), ci: true });
  return out.map((x) => ({ sentinel: "window_start", ...x }));
}

export function buildNeedles({ includeReserved = false } = {}) {
  const list = [
    ...numberNeedles(),
    ...recipeNeedles(),
    ...epochNeedles(),
    ...textNeedles("device_label", DEVICE_LABEL, { caseInsensitive: true }),
    ...textNeedles("provider_label", PROVIDER_LABEL, { caseInsensitive: true }),
  ];
  if (includeReserved) for (const [k, v] of Object.entries(RESERVED)) list.push(...textNeedles(k, v, { caseInsensitive: true }));
  return list.map((n) => ({ ...n, _n: n.ci ? n.needle.toLowerCase() : n.needle }));
}

export function scan(captures, opts = {}) {
  const needles = buildNeedles(opts);
  const findings = [];
  for (const c of captures) {
    if (!KINDS.includes(c.kind)) throw new Error(`capture ${c.name}: unknown kind ${c.kind}`);
    const raw = Buffer.isBuffer(c.content) ? c.content.toString("latin1") : String(c.content ?? "");
    const lower = raw.toLowerCase();
    const squashed = raw.replace(/\s+/g, "");
    for (const n of needles) {
      const hay = n.normalizeWhitespace ? squashed : n.ci ? lower : raw;
      let at = hay.indexOf(n._n);
      while (at >= 0) {
        // A numeric needle must start a number, not sit inside a longer one.
        const okStart = !n.numeric || !/[0-9.]/.test(hay[at - 1] || "");
        if (okStart && (!n.guard || n.guard(hay, at))) {
          findings.push({ capture: c.name, kind: c.kind, sentinel: n.sentinel, encoding: n.encoding, at });
          break;
        }
        at = hay.indexOf(n._n, at + 1);
      }
    }
  }
  return findings;
}

// Known leaks are listed with the issue that removes them; an entry that no
// longer matches anything is stale and fails, so the list only shrinks.
export function applyKnown(findings, known = []) {
  const matches = (k, f) => k.capture === f.capture && k.sentinel === f.sentinel;
  const unexpected = findings.filter((f) => !known.some((k) => matches(k, f)));
  const stale = known.filter((k) => !findings.some((f) => matches(k, f)));
  const expected = findings.filter((f) => known.some((k) => matches(k, f)));
  return { unexpected, stale, expected };
}
