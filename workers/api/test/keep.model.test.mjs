// REL-306 (#52) Keep on /make/: pure model (body, failures, the per-capture key).
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/make/keep-model.ts", "keep-model");
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const input = (o = {}) => ({
  capture: { capture_id: "c1", source_class: "file_import", is_example: false, style: "flow", engine_version: "1.0.0", t_ms: 12000.4, src: PNG, ...o },
  recipe: [0, 0.5, 1], provenance: { signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
});

test("body: q16 recipe, import/connect source, rounded capture time, preview size; no other field", () => {
  const b = M.keepBody(input(), { width: 300, height: 400 });
  assert.deepEqual(Object.keys(b).sort(), ["capture_t_ms", "engine_version", "preview", "provenance", "recipe", "schema_version", "style_id"]);
  assert.deepEqual(b.recipe.points_q16, [0, 32768, 65535]);
  assert.equal(b.capture_t_ms, 12000);
  assert.equal(b.provenance.source_class, "import");
  assert.equal(M.keepBody(input({ source_class: "oauth_api" }), { width: 1, height: 1 }).provenance.source_class, "connect");
  assert.deepEqual(b.preview, { png_base64: "iVBORw0KGgo=", width: 300, height: 400 });
  assert.equal(M.keepBody({ ...input(), draftId: "d_1" }, { width: 1, height: 1 }).draft_id, "d_1");
});

test("an example, a raw series and a non-PNG preview are refused before any request", () => {
  for (const o of [{ is_example: true }, { source_class: "sample" }]) assert.throws(() => M.keepBody(input(o), { width: 1, height: 1 }), /example/);
  assert.throws(() => M.keepBody({ ...input(), recipe: [0, 72, 1] }, { width: 1, height: 1 }), /recipe/);
  assert.throws(() => M.keepBody({ ...input(), recipe: [0.5] }, { width: 1, height: 1 }), /recipe/);
  assert.throws(() => M.keepBody(input({ src: "data:image/jpeg;base64,AAAA" }), { width: 1, height: 1 }), /preview/);
});

test("failures: every state says nothing was lost; retry only where a retry can work", () => {
  const cases = [
    [0, "offline", "offline", undefined], [0, "timeout", "failed", true], [401, "unauthenticated", "failed", false], [403, "member_required", "failed", false],
    [403, "consent_required", "failed", false], [429, "rate_limited", "failed", true], [409, "piece_limit", "failed", false],
    [409, "idempotency_conflict", "failed", true], [400, "invalid_recipe", "failed", false], [413, "body_too_large", "failed", false],
    [503, "keep_unavailable", "failed", true], [500, "error", "failed", true],
  ];
  for (const [s, c, kind, retry] of cases) {
    const r = M.keepFailure(s, c, s === 429 ? 120 : null);
    assert.equal(r.kind, kind, `${s} ${c}`);
    assert.equal(r.retry, retry, `${s} ${c}`);
    assert.match(r.message, /nothing was lost/, `${s} ${c}`);
  }
  assert.equal(M.keepFailure(401, "x").signIn, true);
  assert.equal(M.keepFailure(403, "consent_required").consent, true);
  assert.match(M.keepFailure(429, "rate_limited", 120).message, /about 2 minutes/);
  assert.equal(M.keepFailure(409, "idempotency_conflict").newKey, true);
  assert.deepEqual([...M.STEP_LABELS], ["Consent recorded", "Recipe encrypted", "Number issued", "Preview stored"]);
});

test("the key: one per capture_id (#243 §2), reused until forgotten; a broken store still yields a key", () => {
  const m = new Map(), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  let n = 0;
  const fresh = () => `0b7c3f2e-6a1d-4c8e-9f00-12345678900${n++}`;
  const a = M.keyFor(store, "c1", fresh);
  assert.equal(M.keyFor(store, "c1", fresh), a);
  assert.notEqual(M.keyFor(store, "c2", fresh), a);
  M.forgetKey(store, "c1");
  assert.notEqual(M.keyFor(store, "c1", fresh), a);
  const broken = { getItem() { throw new Error("x"); }, setItem() {}, removeItem() {} };
  assert.match(M.keyFor(broken, "c1", fresh), /^0b7c3f2e/);
});

test("signal kind: the server's closed list; an imported column of another kind is `other`; connect names its own", async () => {
  const R = await (await import("./helpers/app.mjs")).loadModule("src/consumer/recipe.ts", "keep-model-kinds");
  assert.deepEqual([...M.KEEP_SIGNAL_KINDS], [...R.KEEP_SIGNAL_KINDS], "pinned to the server's list");
  assert.equal(M.keepSignalKind("import", "value"), "other");
  assert.equal(M.keepSignalKind("import", null), "other");
  assert.equal(M.keepSignalKind("import", "heart_rate"), "heart_rate");
  assert.equal(M.keepSignalKind("connect", "sleep_stage"), "sleep_stage");
  assert.throws(() => M.keepSignalKind("connect", "value"), (e) => e.code === "provenance");
  assert.throws(() => M.keepSignalKind("connect", "other"), (e) => e.code === "provenance");
});
