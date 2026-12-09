// REL-601 (#95): the sandbox → Studio handoff store. Pure, with a fake Storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../client/lib/sandboxKeep.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const m = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const store = () => { const d = new Map(); return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => d.set(k, String(v)), removeItem: (k) => d.delete(k), d }; };

test("save then read returns the sketch and seed", () => {
  const s = store();
  assert.equal(m.saveKept(s, "function draw(){}", 42.7, 1000), "ok");
  assert.deepEqual(m.readKept(s, 2000), { code: "function draw(){}", seed: 42, at: 1000 });
});

test("empty, too large, and a refusing store are reported, not stored", () => {
  const s = store();
  assert.equal(m.saveKept(s, "  \n", 1), "empty");
  assert.equal(m.saveKept(s, "x".repeat(m.KEEP_MAX + 1), 1), "too_large");
  assert.equal(m.saveKept(null, "x", 1), "unavailable");
  assert.equal(m.saveKept({ setItem() { throw new Error("quota"); } }, "x", 1), "unavailable");
  assert.equal(s.d.size, 0);
});

test("expired, future-dated or malformed entries read as nothing and are cleared", () => {
  for (const raw of [JSON.stringify({ code: "a", seed: 1, at: 0 }), JSON.stringify({ code: "a", seed: 1, at: 10 ** 13 }), "{", JSON.stringify({ code: 5, seed: 1, at: 1 }), JSON.stringify({ code: "a", seed: "1", at: 1 })]) {
    const s = store(); s.setItem(m.KEEP_KEY, raw);
    assert.equal(m.readKept(s, m.KEEP_TTL_MS + 1), null, raw);
    assert.equal(s.d.size, 0, raw);
  }
});

test("clear removes the entry and tolerates a missing store", () => {
  const s = store(); m.saveKept(s, "x", 1);
  m.clearKept(s); m.clearKept(null);
  assert.equal(m.readKept(s), null);
});
