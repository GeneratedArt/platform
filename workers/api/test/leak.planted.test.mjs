// Planted-leak control (REL-510b, GeneratedArt/platform#82): for each surface
// class, one sentinel planted in one sink makes the scan fail and name the
// sink and the field. If this file passes while a plant goes unseen, the
// scanner is blind to that surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync, deflateSync, brotliCompressSync, crc32 } from "node:zlib";
import { scan, buildReport, decode, leaves } from "./leak/scan.mjs";
import { listImageMeta, onlyIccProfile, imageMetaCapture } from "./leak/imageMeta.mjs";
import { SAMPLE_VALUE, WINDOW_START, DEVICE_LABEL, RECIPE_FRAGMENT, RESERVED } from "./leak/sentinels.mjs";

function chunk(type, data) {
  const t = Buffer.from(type, "latin1");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}
function png(extra = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...extra,
    chunk("IDAT", deflateSync(Buffer.from([0, 255, 255, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const iccp = chunk("iCCP", Buffer.concat([Buffer.from("sRGB IEC61966-2.1\0\0", "latin1"), deflateSync(Buffer.alloc(64))]));
function jpeg(segments) {
  const seg = (marker, data) => {
    const len = Buffer.alloc(2);
    len.writeUInt16BE(data.length + 2);
    return Buffer.concat([Buffer.from([0xff, marker]), len, data]);
  };
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments.map(([m, d]) => seg(m, d)), Buffer.from([0xff, 0xd9])]);
}

const CLEAN_LOG = JSON.stringify({ ts: "2026-12-09T10:00:00Z", level: "info", msg: "access", route: "/v1/pieces", status: 201 });

// One plant per surface class named in #82: log line, supplier payload field,
// mail body, R2 key, image text chunk, Workflow step output, analytics
// datapoint, URL; plus HAR, alert, error report, and compressed bodies.
const PLANTS = [
  { surface: "worker log lines", kind: "log", content: `${CLEAN_LOG}\n${JSON.stringify({ msg: "error", route: "/v1/pieces", error_code: `x_${DEVICE_LABEL}` })}`, sentinel: "device_label", field: "[1].error_code" },
  { surface: "supplier order payload", kind: "http_out", content: JSON.stringify({ file: "r2://masters/ordered/o1/a.png", spec: "A3", name: "Test", address: { line1: RESERVED.postal_line }, reference: "job_1" }), sentinel: "postal_line", field: "address.line1", reserved: true },
  { surface: "mail message", kind: "mail", content: JSON.stringify({ to: "x@example.invalid", subject: "Your order", text: `Window started ${new Date(WINDOW_START * 1000).toISOString()}` }), sentinel: "window_start", field: "text" },
  { surface: "R2 object listing (keys)", kind: "r2_list", content: JSON.stringify([{ key: "previews/abc.png" }, { key: `previews/${encodeURIComponent(DEVICE_LABEL)}.png` }]), sentinel: "device_label", field: "[1].key" },
  { surface: "proof image metadata", kind: "image_meta", content: imageMetaCapture("proof", png([iccp, chunk("tEXt", Buffer.from(`Comment\0hr ${SAMPLE_VALUE}`, "latin1"))])).content, sentinel: "sample_value", field: null },
  { surface: "order workflow step outputs", kind: "workflow", content: JSON.stringify({ steps: [{ name: "render", output: { key: "masters/draft/x.png" } }, { name: "notify", output: { points: RECIPE_FRAGMENT } }] }), sentinel: "recipe_fragment", field: null },
  { surface: "analytics datapoints", kind: "analytics", content: JSON.stringify({ event: "keep_clicked", blobs: ["keep_clicked", RESERVED.kept_number], doubles: [1] }), sentinel: "kept_number", field: "blobs[1]", reserved: true },
  { surface: "browser address bar history", kind: "url", content: `https://generatedart.com/make/?w=${WINDOW_START}`, sentinel: "window_start", field: null },
  { surface: "browser requests (HAR)", kind: "har", content: JSON.stringify({ log: { entries: [{ request: { url: "https://api.generatedart.com/v1/events", headers: [{ name: "Referer", value: `https://generatedart.com/?e=${encodeURIComponent(RESERVED.email)}` }] } }] } }), sentinel: "email", field: "log.entries[0].request.headers[0].value", reserved: true },
  { surface: "alert messages", kind: "alert", content: JSON.stringify({ key: "rule:refund_failed", fields: { count: 1, queue: `/admin/orders/?t=${RESERVED.token_prefix}abc` } }), sentinel: "token_prefix", field: "fields.queue", reserved: true },
  { surface: "client error reports", kind: "error_report", content: JSON.stringify({ name: "TypeError", page: "/make/", message: `bad value ${SAMPLE_VALUE.toFixed(3)}` }), sentinel: "sample_value", field: "message" },
  { surface: "supplier call (gzip body)", kind: "http_out", content: gzipSync(JSON.stringify({ reference: "job_2", note: DEVICE_LABEL })), sentinel: "device_label", field: "note" },
  { surface: "mail (brotli body)", kind: "mail", encoding: "br", content: brotliCompressSync(Buffer.from(JSON.stringify({ rows: Array.from({ length: 200 }, (_, i) => ({ i, v: i * 3 })), device: DEVICE_LABEL }))), sentinel: "device_label", field: "device" },
];

for (const p of PLANTS) {
  test(`planted ${p.sentinel} in ${p.surface} (${p.kind}) is found and names its field`, () => {
    const cap = { name: p.surface, kind: p.kind, content: p.content, encoding: p.encoding };
    if (Buffer.isBuffer(p.content)) assert.ok(!p.content.toString("latin1").includes(DEVICE_LABEL), "compressed plant must not show in raw bytes");
    const findings = scan([cap], { includeReserved: true }).filter((f) => f.sentinel === p.sentinel);
    assert.ok(findings.length > 0, "scan missed the plant");
    assert.equal(findings[0].capture, p.surface);
    if (p.field) assert.ok(findings.some((f) => f.field === p.field), `field: got ${findings.map((f) => f.field)}`);
    // Without the plant the same surface is clean.
    const clean = { ...cap, content: p.kind === "url" ? "https://generatedart.com/make/" : CLEAN_LOG, encoding: undefined };
    assert.deepEqual(scan([clean], { includeReserved: true }), []);
  });
}

test("class P sentinels are reported as class P, class H as H", () => {
  const f = scan([{ name: "m", kind: "mail", content: `${RESERVED.email} ${DEVICE_LABEL}` }], { includeReserved: true });
  assert.ok(f.some((x) => x.sentinel === "email" && x.class === "P"));
  assert.ok(f.some((x) => x.sentinel === "device_label" && x.class === "H"));
});

test("report: surface x class matrix, bytes per surface, empty captures listed, no sentinel value printed", () => {
  const caps = PLANTS.map((p) => ({ name: p.surface, kind: p.kind, content: p.content, encoding: p.encoding }));
  caps.push({ name: "consumer D1 dump", kind: "d1_dump", content: "" });
  const report = buildReport(caps, scan(caps, { includeReserved: true }));
  assert.deepEqual(report.empty, ["consumer D1 dump"]);
  for (const p of PLANTS) assert.ok(report.surfaces[p.surface].bytes > 0);
  assert.equal(report.surfaces["supplier order payload"].P, 1);
  assert.ok(report.surfaces["worker log lines"].H >= 1);
  const text = JSON.stringify(report);
  for (const v of [...Object.values(RESERVED), DEVICE_LABEL, String(SAMPLE_VALUE), String(WINDOW_START)]) assert.ok(!text.includes(v), `report prints ${v}`);
});

test("image metadata: PNG text chunks (tEXt, zTXt, iTXt), eXIf; JPEG APPn and COM; ICC alone is clean", () => {
  const z = Buffer.concat([Buffer.from("Description\0\0", "latin1"), deflateSync(Buffer.from(DEVICE_LABEL))]);
  const it = Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), Buffer.from(`<x>${WINDOW_START}</x>`)]);
  const img = png([iccp, chunk("zTXt", z), chunk("iTXt", it), chunk("eXIf", Buffer.from("MM\0*exif"))]);
  const types = listImageMeta(img).map((m) => m.type);
  assert.deepEqual(types, ["iCCP", "zTXt", "iTXt", "eXIf"]);
  assert.equal(onlyIccProfile(img), false);
  const hits = scan([imageMetaCapture("preview", img)]).map((f) => f.sentinel);
  assert.ok(hits.includes("device_label") && hits.includes("window_start"));

  assert.equal(onlyIccProfile(png([iccp])), true);
  const jpg = jpeg([[0xe0, Buffer.from("JFIF\0\x01\x01", "latin1")], [0xe2, Buffer.from("ICC_PROFILE\0\x01\x01", "latin1")], [0xfe, Buffer.from(`made on ${DEVICE_LABEL}`)]]);
  assert.deepEqual(listImageMeta(jpg).map((m) => m.type), ["APP0", "ICC_PROFILE", "COM"]);
  assert.equal(onlyIccProfile(jpg), false);
  assert.equal(onlyIccProfile(jpeg([[0xe0, Buffer.from("JFIF\0", "latin1")], [0xe2, Buffer.from("ICC_PROFILE\0", "latin1")]])), true);
});

test("decode and leaves: non-compressed buffers pass through; plain text has no fields", () => {
  assert.equal(decode({ content: Buffer.from("hello") }), "hello");
  assert.deepEqual(leaves("not json\nat all"), []);
  assert.deepEqual(leaves('{"a":{"b":[1,"x"]}}').filter(([p]) => !p.endsWith("{key}")), [["a.b[0]", "1"], ["a.b[1]", "x"]]);
});
