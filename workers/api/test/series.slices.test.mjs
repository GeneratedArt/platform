// REL-603 (#96): fromColumnsSliced builds the same Series as fromColumns, in bounded slices,
// and stops on Cancel. Synthetic columns only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";

const M = await bundleClient({
  "client/make/window-segment": ["fromColumns"],
  "client/make/series-slices": ["fromColumnsSliced", "SeriesBuildCancelled", "SLICE_ROWS"],
});

const META = { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "Europe/Zurich" };
const T0 = 1_780_000_000;

/** Deterministic pseudo-random numbers, so every run sees the same columns. */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

function cols(n, { order = "sorted", dups = 0, offsets = "all", timed = true, seed = 1, start = T0 } = {}) {
  const r = rng(seed);
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    t[i] = timed ? start + i * 30 : i;
    v[i] = 60 + Math.round(r() * 40);
    offset[i] = offsets === "none" ? NaN : offsets === "some" ? (r() < 0.3 ? 3600 : NaN) : (i < n / 2 ? 3600 : 7200);
  }
  for (let d = 0; d < dups; d++) { const i = 1 + Math.floor(r() * (n - 1)); t[i] = t[i - 1]; }
  if (order === "shuffled") for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); for (const a of [t, v, offset]) { const x = a[i]; a[i] = a[j]; a[j] = x; } }
  if (order === "one-swap" && n > 3) { const i = n >> 1; for (const a of [t, v, offset]) { const x = a[i]; a[i] = a[i + 1]; a[i + 1] = x; } }
  return { t, v, offset, n, timed };
}

const plain = (s) => ({ ...s, t: Array.from(s.t), v: Array.from(s.v), offset_s: Array.from(s.offset_s) });
const now = () => Promise.resolve();

const CASES = [
  ["empty", cols(0)],
  ["one row", cols(1)],
  ["sorted, offsets written, offset change mid-file", cols(5000)],
  ["sorted, duplicates", cols(5000, { dups: 40, seed: 2 })],
  ["shuffled, duplicates", cols(5000, { order: "shuffled", dups: 25, seed: 3 })],
  ["one swap at the middle", cols(5000, { order: "one-swap", seed: 4 })],
  ["some offsets missing (carried forward)", cols(5000, { offsets: "some", seed: 5 })],
  // Wall-clock times read in the device zone across the 2026-03-29 DST change in Europe/Zurich.
  ["no offsets, across a DST change", cols(6000, { offsets: "none", seed: 6, start: Date.UTC(2026, 2, 28, 22) / 1000 })],
  ["untimed", cols(3000, { timed: false, offsets: "none", seed: 7 })],
];

for (const [name, c] of CASES) {
  test(`same Series as fromColumns: ${name}, at slice sizes 1, 7, 997 and the default`, async () => {
    const want = plain(M.fromColumns(c, META));
    for (const sliceRows of [1, 7, 997, undefined]) {
      const got = plain(await M.fromColumnsSliced(c, META, { sliceRows, yieldFn: now }));
      assert.deepEqual(got, want, `sliceRows ${sliceRows}`);
    }
  });
}

test("bounded: no slice walks more than sliceRows rows, and a large file yields many times", async () => {
  const n = 250_000;
  const c = cols(n, { dups: 10, seed: 8 });
  let yields = 0;
  await M.fromColumnsSliced(c, META, { sliceRows: 10_000, yieldFn: async () => { yields++; } });
  // Sorted check (24) plus the main pass (24); the offset scan stops at row 0.
  assert.equal(yields, 2 * (Math.ceil(n / 10_000) - 1));
  assert.equal(M.SLICE_ROWS, 100_000);
});

test("cancel before the start, during the sorted check and during the main pass: cancelled, and a retry gives the full Series", async () => {
  const c = cols(50_000, { seed: 9 });
  const want = plain(M.fromColumns(c, META));
  for (const at of [0, 1, 3, 8]) {
    const ac = new AbortController();
    if (at === 0) ac.abort();
    let k = 0;
    const p = M.fromColumnsSliced(c, META, { sliceRows: 5000, signal: ac.signal, yieldFn: async () => { if (++k === at) ac.abort(); } });
    await assert.rejects(p, (e) => e instanceof M.SeriesBuildCancelled && e.code === "cancelled", `abort at yield ${at}`);
    if (at) assert.equal(k, at, "no further slice runs after the cancel");
  }
  const again = plain(await M.fromColumnsSliced(c, META, { sliceRows: 5000, signal: new AbortController().signal, yieldFn: now }));
  assert.deepEqual(again, want, "retry on the same columns");
});

test("the input columns are not changed (a retry can reuse them)", async () => {
  const c = cols(4000, { order: "shuffled", dups: 5, seed: 10 });
  const copy = { t: Float64Array.from(c.t), v: Float64Array.from(c.v), offset: Float64Array.from(c.offset) };
  await M.fromColumnsSliced(c, META, { sliceRows: 333, yieldFn: now });
  assert.deepEqual([Array.from(c.t), Array.from(c.v), Array.from(c.offset)], [Array.from(copy.t), Array.from(copy.v), Array.from(copy.offset)]);
});

test("uses real task yields by default (setTimeout), so the event loop runs between slices", async () => {
  const c = cols(30_000, { seed: 11 });
  let ticks = 0;
  const iv = setInterval(() => ticks++, 0);
  await M.fromColumnsSliced(c, META, { sliceRows: 3000 });
  clearInterval(iv);
  assert.ok(ticks > 0, "a timer ran while the series was built");
});
