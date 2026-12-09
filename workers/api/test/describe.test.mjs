// REL-602 (#38): artwork descriptions never carry body data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../client/lib/describe.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const mod = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("every style has a description with no digit, metric, time or device", () => {
  for (const s of mod.DESCRIBED_STYLES) {
    for (const pal of [null, [{ h: 10 }, { h: 200, l: 20 }, { h: 300 }], Array.from({ length: 5 }, (_, i) => ({ h: i * 71 }))]) {
      const d = mod.describeArtwork(s, pal);
      assert.ok(d.length > 20, s);
      assert.equal(d.split(". ").length >= 1, true);
      assert.doesNotMatch(d, /\d|bpm|heart|sleep|hour|\b\d{1,2}:\d{2}\b/i, `${s}: ${d}`);
    }
  }
});

test("palette colours are named in words", () => {
  assert.match(mod.describeArtwork("flow", [{ h: 220 }, { h: 175 }, { h: 300 }]), /Colours: blue, cyan and magenta on pale paper\./);
  assert.equal(mod.hueName({ h: 240, l: 20 }), "deep indigo");
});

test("assertSafe rejects values, times and device names", () => {
  for (const bad of ["72 bpm", "heart rate", "from 23:00", "on a Garmin", "eight hours"]) {
    assert.throws(() => mod.assertSafe(bad), /forbidden/, bad);
  }
});
