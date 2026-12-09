// Contract tests for the REL-005 spike Worker with mock bindings (no network).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { makeHandler, validateRenderParams } from "../src/worker.mjs";

function mocks({ fail } = {}) {
  const store = new Map(), kvm = new Map();
  let clock = 1_700_000_000_000, id = 0;
  const bucket = {
    async put(k, v) { store.set(k, typeof v === "string" ? new TextEncoder().encode(v) : new Uint8Array(v)); },
    async get(k) { const v = store.get(k); return v ? { arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) } : null; },
    async head(k) { return store.has(k) ? {} : null; },
  };
  const kv = { get: async (k) => kvm.get(k) ?? null, put: async (k, v) => void kvm.set(k, v), delete: async (k) => void kvm.delete(k) };
  const png = new Uint8Array(1000).map((_, i) => i & 0xff);
  const fileSha = createHash("sha256").update(png).digest("hex");
  let handler;
  const deps = {
    now: () => (clock += 5),
    randomId: () => "id" + String(++id).padStart(6, "0"),
    presign: async (key) => `https://acct.eu.r2.cloudflarestorage.com/staging-consumer/${key}?X-Amz-Signature=mock`,
    bucket, kv,
    async renderInBrowser(p, { uploadUrl, uploadToken }) {
      if (fail) throw new Error(fail);
      const base = { sha256_pixels: "p".repeat(64), sha256_file: fileSha, bytes: png.length, browser_version: "MockChrome/1", session_ms: 1234 };
      if (p.upload === "worker") return { ...base, png };
      // presigned: the page PUTs straight to storage; the mock writes where the URL points
      const key = new URL(uploadUrl).pathname.replace(/^\/staging-consumer\//, "");
      await bucket.put(key, png);
      void uploadToken; return base;
    },
  };
  handler = makeHandler(deps);
  return { handler, store, kvm, png, env: { SPIKE_KEY: "k".repeat(32) } };
}
const body = (o) => ({ recipe_id: "synthetic-01", style: "flow", width: 3600, height: 4800, steps: 360, upload: "worker", ...o });
const post = (h, env, b, key = env.SPIKE_KEY) => h(new Request("https://spike.test/spike/render", { method: "POST", headers: { "x-spike-key": key, "content-type": "application/json" }, body: JSON.stringify(b) }), env);

test("params validation", () => {
  assert.equal(validateRenderParams(body()), null);
  assert.equal(validateRenderParams(body({ recipe_id: "real-user" })), "recipe_id");
  assert.equal(validateRenderParams(body({ width: 3600, height: 4000 })), "aspect must be 3:4");
  assert.equal(validateRenderParams(body({ upload: "ftp" })), "upload");
});

test("render rejects a bad key with 401 bad_key and bad params with 422", async () => {
  const { handler, env } = mocks();
  assert.equal((await post(handler, env, body(), "nope")).status, 401);
  const r = await post(handler, env, body({ style: "x" }));
  assert.equal(r.status, 422);
  assert.deepEqual(await r.json(), { error: "bad_params", field: "style" });
});

for (const upload of ["worker", "presigned"]) {
  test(`${upload} path: stored object hash equals the page hash; report lists every render`, async () => {
    const { handler, env } = mocks();
    for (let i = 0; i < 3; i++) {
      const r = await post(handler, env, body({ upload, run: "run-a" }));
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.stored_matches, true);
      assert.equal(j.key, `spike/rel-005/run-a/${i + 1}.png`);
    }
    const rep = await (await handler(new Request("https://spike.test/spike/report/run-a", { headers: { "x-spike-key": env.SPIKE_KEY } }), env)).json();
    assert.equal(rep.rows.length, 3);
    assert.ok(rep.rows.every((r) => r.stored_matches && r.close_reason === null && r.browser_version));
  });
}

test("upload token is one-time, run/n bound, and a second upload is 409", async () => {
  const { handler, env, kvm } = mocks();
  kvm.set("tok:t1", JSON.stringify({ run: "run-b", n: 1, exp: Date.now() * 10 }));
  kvm.set("tok:t2", JSON.stringify({ run: "run-b", n: 1, exp: Date.now() * 10 }));
  const put = (tok, path = "/spike/upload/run-b/1") => handler(new Request("https://spike.test" + path, { method: "PUT", headers: { authorization: "Bearer " + tok }, body: new Uint8Array([1, 2, 3]) }), env);
  assert.equal((await put("t1", "/spike/upload/run-b/2")).status, 401);
  assert.equal((await put("t1")).status, 201);
  assert.equal((await put("t1")).status, 401);
  assert.equal((await put("t2")).status, 409);
  assert.equal((await put("missing")).status, 401);
});

test("browser failures map to 502 browser_closed and 504 render_timeout and are recorded", async () => {
  let m = mocks({ fail: "Target closed: out of memory" });
  let r = await post(m.handler, m.env, body({ run: "run-c" }));
  assert.equal(r.status, 502);
  assert.equal((await r.json()).close_reason, "Target closed: out of memory");
  m = mocks({ fail: "Navigation timeout of 600000 ms exceeded" });
  r = await post(m.handler, m.env, body({ run: "run-d" }));
  assert.equal(r.status, 504);
});

test("unknown run is 404 no_such_run; nothing is served without the key", async () => {
  const { handler, env } = mocks();
  assert.equal((await handler(new Request("https://spike.test/spike/report/none-such"), env)).status, 401);
  assert.equal((await handler(new Request("https://spike.test/spike/report/none-such", { headers: { "x-spike-key": env.SPIKE_KEY } }), env)).status, 404);
});
