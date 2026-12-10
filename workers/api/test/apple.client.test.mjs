// REL-209b (#75) × REL-208 (#51): the page side of the Apple export Worker, with a fake Worker.
// The in-flight marker is set for each request and cleared on any answer and on Cancel; a Worker
// that dies leaves it set (so the next load offers the low-memory fallback). Window labels carry
// boundaries only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";

const A = await bundleClient({
  "client/import/apple/client": ["AppleClient", "AppleImportError", "inflightOnLoad"],
  "client/import/apple/limits": ["INFLIGHT_KEY"],
});
const P = await bundleClient({ "client/make/import-panel": ["appleWindowLabel"] }).catch(() => null);

function fakes() {
  const store = new Map();
  const storage = { setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k), getItem: (k) => store.get(k) ?? null };
  const workers = [];
  const make = () => {
    const w = { posted: [], terminated: false, onmessage: null, onerror: null, postMessage(m) { this.posted.push(m); }, terminate() { this.terminated = true; } };
    workers.push(w);
    return w;
  };
  return { store, storage, workers, make };
}
const file = { name: "export.zip", size: 10 };

test("index: marker set while the request runs, cleared on the answer; progress passes through", async () => {
  const f = fakes();
  const c = new A.AppleClient("/w.js", f.make, f.storage);
  const seen = [];
  const p = c.index(file, (x) => seen.push(x));
  assert.equal(f.store.get(A.INFLIGHT_KEY), "1");
  assert.deepEqual(f.workers[0].posted, [{ type: "index", file }]);
  f.workers[0].onmessage({ data: { type: "progress", bytes: 5, total: 10 } });
  f.workers[0].onmessage({ data: { type: "index", windows: [{ id: "n1" }], heart_rate_records: 3, sleep_records: 1 } });
  assert.deepEqual(await p, { windows: [{ id: "n1" }], heart_rate_records: 3, sleep_records: 1 });
  assert.deepEqual(seen, [{ bytes: 5, total: 10 }]);
  assert.equal(f.store.has(A.INFLIGHT_KEY), false);
});

test("extract: columns come back as Float64Arrays; an error answer is a code only and clears the marker", async () => {
  const f = fakes();
  const c = new A.AppleClient("/w.js", f.make, f.storage);
  const p = c.extract(file, { start: 1, end: 2 });
  assert.deepEqual(f.workers[0].posted, [{ type: "extract", file, start: 1, end: 2 }]);
  const t = new Float64Array([1, 2]).buffer, v = new Float64Array([60, 61]).buffer, o = new Float64Array([3600, 3600]).buffer;
  f.workers[0].onmessage({ data: { type: "signal", t, v, offset: o, n: 2 } });
  const r = await p;
  assert.ok(r.t instanceof Float64Array && r.v instanceof Float64Array && r.offset instanceof Float64Array);
  assert.deepEqual([...r.v], [60, 61]);
  const q = c.extract(file, { start: 1, end: 2 });
  f.workers[0].onmessage({ data: { type: "error", code: "nosignal" } });
  await assert.rejects(q, (e) => e instanceof A.AppleImportError && e.code === "nosignal" && e.message === "nosignal");
  assert.equal(f.store.has(A.INFLIGHT_KEY), false);
});

test("cancel terminates the Worker, rejects with cancelled, clears the marker; the next request gets a new Worker", async () => {
  const f = fakes();
  const c = new A.AppleClient("/w.js", f.make, f.storage);
  const p = c.index(file);
  c.cancel();
  await assert.rejects(p, (e) => e.code === "cancelled");
  assert.equal(f.workers[0].terminated, true);
  assert.equal(f.store.has(A.INFLIGHT_KEY), false);
  const q = c.index(file);
  assert.equal(f.workers.length, 2, "a fresh Worker");
  f.workers[1].onmessage({ data: { type: "index", windows: [], heart_rate_records: 0, sleep_records: 0 } });
  await q;
});

test("a Worker that dies rejects with worker_failed and leaves the marker for the next load", async () => {
  const f = fakes();
  const c = new A.AppleClient("/w.js", f.make, f.storage);
  const p = c.index(file);
  let prevented = false;
  f.workers[0].onerror({ preventDefault: () => { prevented = true; } });
  await assert.rejects(p, (e) => e.code === "worker_failed");
  assert.equal(prevented, true);
  assert.equal(f.store.get(A.INFLIGHT_KEY), "1");
  assert.equal(A.inflightOnLoad(f.storage), "1");
  assert.equal(A.inflightOnLoad({ getItem: () => { throw new Error("blocked"); } }), null, "storage off: no marker");
});

test("window labels: kind, local day and times at the written offset, length; never a value", { skip: !P && "panel bundle needs a DOM" }, () => {
  const start = Date.UTC(2031, 0, 26, 22, 10) / 1000;
  const label = P.appleWindowLabel({ kind: "night", start, end: start + 7 * 3600 + 55 * 60, offset_start: 3600, offset_end: 3600 });
  assert.equal(label, "Night · Sun, 26 Jan 2031 · 23:10–07:05 · 7 h 55 min");
  assert.equal(P.appleWindowLabel({ kind: "workout", activity: "running", start, end: start + 1800, offset_start: 0, offset_end: 0 }), "Workout (running) · Sun, 26 Jan 2031 · 22:10–22:40 · 30 min");
});
