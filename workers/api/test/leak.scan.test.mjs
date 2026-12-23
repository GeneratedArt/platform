// Scanner self-test (REL-510a, GeneratedArt/platform#40): every encoding a
// sentinel can take is found, clean text is not flagged, the known-leak list
// only shrinks, and the committed fixtures match their generator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scan, applyKnown, buildNeedles, base64Needles, KINDS } from "./leak/scan.mjs";
import { REGISTRY, captureAll, workerLines } from "./leak/registry.mjs";
import { SAMPLE_VALUE, RECIPE_FRAGMENT, WINDOW_START, DEVICE_LABEL, PROVIDER_LABEL, FIXTURES, writeFixtures } from "./leak/sentinels.mjs";
import { runScan } from "../scripts/leak_scan.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const one = (content, kind = "log") => scan([{ name: "t", kind, content }]);
const found = (content, sentinel) => one(content).some((f) => f.sentinel === sentinel);

function u16(points, le) {
  const b = Buffer.alloc(points.length * 2);
  points.forEach((p, i) => (le ? b.writeUInt16LE(p, i * 2) : b.writeUInt16BE(p, i * 2)));
  return b;
}

test("sample value is found plain, rounded and as raw float bytes", () => {
  assert.ok(found(`{"v":${SAMPLE_VALUE}}`, "sample_value"));
  assert.ok(found(`avg=${SAMPLE_VALUE.toFixed(2)}`, "sample_value"));
  const f = Buffer.alloc(8);
  f.writeDoubleLE(SAMPLE_VALUE);
  assert.ok(found(`blob ${f.toString("hex")} end`, "sample_value"));
  assert.ok(found(`b64:${Buffer.concat([Buffer.from("xy"), f]).toString("base64")}`, "sample_value"));
  // inside a longer number it is not the sentinel
  assert.ok(!found("v=1987.65", "sample_value"));
});

test("recipe fragment is found as JSON, hex and base64 at any alignment", () => {
  assert.ok(found(`[ ${RECIPE_FRAGMENT.join(", ")} ]`, "recipe_fragment"));
  for (const le of [true, false]) {
    const buf = u16(RECIPE_FRAGMENT, le);
    assert.ok(found(buf.toString("hex").toUpperCase(), "recipe_fragment"));
    for (let pad = 0; pad < 3; pad++) {
      const blob = Buffer.concat([Buffer.alloc(pad, 7), buf, Buffer.from([1, 2])]);
      assert.ok(found(blob.toString("base64"), "recipe_fragment"), `base64 pad ${pad}`);
      assert.ok(found(blob.toString("base64url"), "recipe_fragment"), `base64url pad ${pad}`);
    }
  }
});

test("window start is found as seconds, ms, ISO date and clock time; a log ts of today is not", () => {
  assert.ok(found(`w=${WINDOW_START}`, "window_start"));
  assert.ok(found(`w=${WINDOW_START * 1000}`, "window_start"));
  assert.ok(found("day 2009-02-13", "window_start"));
  assert.ok(found("at 23:31 local", "window_start"));
  assert.ok(!found('{"ts":"2026-12-09T23:31:02.120Z","msg":"x"}', "window_start"));
  // minute 23, second 31 of any hour is not 23:31 either; the window's own time still is
  assert.ok(!found('{"ts":"2026-12-23T16:23:31.402Z","msg":"x"}', "window_start"));
  assert.ok(!found("[wrangler:info] 16:23:31 ready", "window_start"));
  assert.ok(found("from 23:31:30 on", "window_start"));
  assert.ok(found("2009-02-13T23:31:30.000Z", "window_start"));
  assert.ok(found("2009-02-14 at 23:31", "window_start"));
  assert.ok(!found("id=91234567890", "window_start"));
});

test("text labels are found case-insensitively and in every encoding", () => {
  for (const [label, value] of [["device_label", DEVICE_LABEL], ["provider_label", PROVIDER_LABEL]]) {
    const bytes = Buffer.from(value);
    for (const text of [value, value.toLowerCase(), encodeURIComponent(value), bytes.toString("hex"), Buffer.concat([Buffer.from("a"), bytes]).toString("base64"), Buffer.concat([Buffer.from("ab"), bytes]).toString("base64url")]) {
      assert.ok(found(`x ${text} y`, label), `${label}: ${text}`);
    }
  }
});

test("base64 needles only keep characters that depend on the sentinel", () => {
  const bytes = Buffer.from("ABCDEFGHIJ");
  for (const n of base64Needles(bytes)) {
    for (let pad = 0; pad < 3; pad++) {
      const enc = Buffer.concat([Buffer.alloc(pad, 0xff), bytes, Buffer.from([0x33])]).toString("base64");
      if (enc.includes(n)) return; // at least one alignment matches; all are checked above
    }
  }
  assert.fail("no alignment matched");
});

test("a clean capture has no findings", () => {
  const clean = [
    '{"ts":"2026-12-09T10:00:00.000Z","level":"info","msg":"access","route":"/v1/projects/:id","status":200,"ms":12}',
    "INSERT INTO projects VALUES('p_1','Untitled',0.5,1765274400);",
    "captures/p_1/thumb.png",
  ].join("\n");
  for (const kind of KINDS) assert.deepEqual(one(clean, kind), []);
  assert.throws(() => scan([{ name: "x", kind: "nope", content: "" }]), /unknown kind/);
});

test("reserved sentinels are only searched when asked", () => {
  const all = buildNeedles({ includeReserved: true }).length;
  assert.ok(all > buildNeedles().length);
});

test("known leaks: unexpected fails, matching passes, stale fails", () => {
  const findings = [{ capture: "a", sentinel: "sample_value" }];
  assert.equal(applyKnown(findings, []).unexpected.length, 1);
  const ok = applyKnown(findings, [{ capture: "a", sentinel: "sample_value" }]);
  assert.deepEqual([ok.unexpected.length, ok.stale.length, ok.expected.length], [0, 0, 1]);
  const stale = applyKnown([], [{ capture: "a", sentinel: "sample_value" }]);
  assert.equal(stale.stale.length, 1);
});

test("committed known_leaks.json entries name a registered capture and an issue", () => {
  const { known } = JSON.parse(readFileSync(join(here, "leak", "known_leaks.json"), "utf8"));
  const names = new Set(REGISTRY.map((e) => e.name));
  for (const k of known) {
    assert.ok(names.has(k.capture), k.capture);
    assert.match(k.issue, /^#\d+/);
  }
});

test("worker log selection drops wrangler's own request lines", () => {
  const raw = `[wrangler:info] GET /v1/nope/${DEVICE_LABEL} 404 Not Found (3ms)\n{"ts":"2026-12-09T10:00:00Z","msg":"access","route":"/*"}`;
  const sel = workerLines(raw);
  assert.ok(!sel.includes(DEVICE_LABEL));
  assert.ok(sel.includes('"route":"/*"'));
});

test("runScan: missing, empty and leaking captures fail; a clean directory passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "leak-"));
  const known = join(dir, "known.json");
  writeFileSync(known, JSON.stringify({ known: [] }));
  assert.equal(runScan({ dir, knownFile: known }).ok, false); // nothing captured
  const access = '{"ts":"2026-12-09T10:00:00Z","msg":"access","route":"/health"}';
  const clientErr = '{"ts":"2026-12-09T10:00:01Z","msg":"client_error","kind":"error"}';
  writeFileSync(join(dir, "worker.log"), `${access}\n`);
  for (const f of ["maker.sql", "r2_keys.txt", "kv_keys.txt"]) writeFileSync(join(dir, f), "");
  const empty = runScan({ dir, knownFile: known });
  assert.equal(empty.ok, false);
  assert.ok(empty.missing.some((m) => m.includes("client_error")));
  const analytics = '{"ts":"2026-12-09T10:00:02Z","level":"info","event":"entry_path_chosen","props":["import"],"msg":"analytics_event"}';
  writeFileSync(join(dir, "worker.log"), `${access}\n${clientErr}\n${analytics}\n`);
  assert.equal(runScan({ dir, knownFile: known }).ok, true);
  writeFileSync(join(dir, "kv_keys.txt"), `session:${DEVICE_LABEL}\n`);
  const leak = runScan({ dir, knownFile: known });
  assert.equal(leak.ok, false);
  assert.deepEqual(leak.unexpected.map((f) => [f.capture, f.sentinel]), [["KV key listing", "device_label"]]);
});

test("committed leak fixtures match their generator", () => {
  const fx = join(here, "fixtures", "leak");
  for (const [name, gen] of Object.entries(FIXTURES)) {
    assert.equal(readFileSync(join(fx, name), "utf8"), gen(), `${name} is stale: run node test/leak/sentinels.mjs --write`);
  }
  const out = mkdtempSync(join(tmpdir(), "leakfx-"));
  writeFixtures(out);
  assert.equal(readFileSync(join(out, "MANIFEST.json"), "utf8"), readFileSync(join(fx, "MANIFEST.json"), "utf8"));
});
