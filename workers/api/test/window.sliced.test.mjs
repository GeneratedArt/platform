// REL-603 (#96): the sliced builders used on the main thread give exactly what the one-task
// builders give, and they yield. fromColumnsSliced (import panel) and segmentWindowsSliced
// (the picker's windows) exist so a two-million-reading import never runs in one long task.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { hrRuns, T0 } from "./fixtures/import/generate.mjs";

const M = await bundleClient({
  "client/make/window-segment": ["fromColumns", "fromColumnsSliced", "segmentWindows", "segmentWindowsSliced"],
});

const H = 3600;
const rows = hrRuns([
  { start: T0 - 1 * H, seconds: 7 * H, every: 30 },
  { start: T0 + 10 * H, seconds: 50 * 60, every: 5 },
  { start: T0 + 22 * H, seconds: 7.5 * H, every: 30 },
]);
function columns({ shuffle = false, naive = false, dup = false } = {}) {
  let r = rows.slice();
  if (dup) r = r.concat(r.slice(0, 50));
  if (shuffle) r = r.map((x, i) => [((i * 2654435761) >>> 0) % 1000003, x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const n = r.length;
  const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
  r.forEach((x, i) => { t[i] = naive ? x.t + x.off : x.t; v[i] = x.hr; offset[i] = naive ? NaN : x.off; });
  return { t, v, offset, n, timed: true };
}
const META = { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "Europe/Zurich" };
const plain = (s) => ({ ...s, t: Array.from(s.t), v: Array.from(s.v), offset_s: Array.from(s.offset_s) });

for (const opt of [{}, { shuffle: true }, { naive: true }, { dup: true, shuffle: true }]) {
  test(`fromColumnsSliced equals fromColumns and yields between slices ${JSON.stringify(opt)}`, async () => {
    const c = columns(opt);
    let yields = 0;
    const sliced = await M.fromColumnsSliced(c, META, { sliceRows: 97, yieldFn: async () => { yields++; } });
    assert.deepEqual(plain(sliced), plain(M.fromColumns(columns(opt), META)));
    assert.equal(yields, Math.floor((c.n - 1) / 97));
  });
}

test("segmentWindowsSliced equals segmentWindows and yields after the split and after each run", async () => {
  const s = M.fromColumns(columns(), META);
  let yields = 0;
  const sliced = await M.segmentWindowsSliced(s, { yieldFn: async () => { yields++; } });
  const one = M.segmentWindows(s);
  assert.deepEqual(sliced, one);
  assert.equal(one.candidates.length, 4);
  assert.equal(yields, 1 + 3);
});
