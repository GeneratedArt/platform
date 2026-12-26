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
  assert.equal(M.keepHeading(M.keepFailure(0, "dropped")), "The piece was not kept.", "only a lost answer to the piece itself is unsure (keep.ts)");
  assert.equal(M.keepHeading({ kind: "offline", message: "", unsure: true }), "We do not know yet whether the piece was kept.");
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
  for (const k of [null, undefined, "", "unknown"]) assert.throws(() => M.keepSignalKind("import", k), /provenance/, `a missing kind (${k}) is not a claim`);
  assert.equal(M.keepSignalKind("import", "heart_rate"), "heart_rate");
  assert.equal(M.keepSignalKind("connect", "sleep_stage"), "sleep_stage");
  assert.throws(() => M.keepSignalKind("connect", "value"), (e) => e.code === "provenance");
  assert.throws(() => M.keepSignalKind("connect", "other"), (e) => e.code === "provenance");
});

// The payload contract for the /make/ shell (S03): what a capture must carry for
// POST /v1/pieces to accept it. Each client body goes through the server's own
// parser, so a drift on either side fails here.
test("payload contract: engine and signal kind, each body run through the server's parseKeepRequest", async () => {
  const R = await loadModule("src/consumer/recipe.ts", "keep-model-contract");
  assert.deepEqual([...M.KEEP_ENGINE_VERSIONS], [...R.ENGINE_VERSIONS], "engine list pinned to the server's");
  // a time series must span the full range; a real 1×1 PNG
  const recipe = Array.from({ length: 60 }, (_, i) => i / 59);
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const body = (source_class, signal_kind, engine_version = "1.0.0") =>
    M.keepBody({ capture: { capture_id: "c1", source_class, is_example: false, style: "flow", engine_version, t_ms: 33000, src: png }, recipe, provenance: { signal_kind, duration_band: "15–60 min", coverage_band: "full" } }, { width: 1, height: 1 });
  const server = (b) => { try { R.parseKeepRequest(JSON.parse(JSON.stringify(b))); return "ok"; } catch (e) { return e.code ?? e.message; } };
  const cases = [
    // [source_class, kind from the window picker, signal_kind sent, server]
    ["file_import", "value", "other", "ok"],
    ["file_import", "heart_rate", "heart_rate", "ok"],
    ["oauth_api", "heart_rate", "heart_rate", "ok"],
    ["oauth_api", "sleep_stage", "sleep_stage", "ok"],
    ["oauth_api", "workout_heart_rate", "workout_heart_rate", "ok"],
  ];
  for (const [src, kind, sent, want] of cases) {
    const b = body(src, kind);
    assert.equal(b.provenance.signal_kind, sent, `${src}/${kind}`);
    assert.equal(server(b), want, `${src}/${kind} on the server`);
  }
  // refused before any request, never sent
  assert.throws(() => body("oauth_api", "value"), /provenance/, "a connect kind outside the list");
  assert.throws(() => body("file_import", undefined), /provenance/, "an import with no kind");
  assert.throws(() => body("file_import", "unknown"), /provenance/, "the shell's old `?? \"unknown\"`");
  assert.throws(() => body("oauth_api", "other"), /provenance/, "connect may not be `other`");
  assert.throws(() => body("file_import", "value", "make-preview-1"), /engine/, "the /make/ preview renderer is not engine v1");
  // must-fail control: the same body with the preview engine is what the server refuses
  const bad = body("file_import", "value"); bad.engine_version = "make-preview-1";
  assert.equal(server(bad), "unsupported_engine");
  const bad2 = body("file_import", "value"); bad2.provenance.signal_kind = "value";
  assert.equal(server(bad2), "invalid_body");
});
