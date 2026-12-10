// REL-106 (#48): /make/ flow state, capture provenance and the entry contract.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "..");
const repo = resolve(api, "..", "..");

const M = await bundleClient({
  "client/make/state": ["initialState", "reduce", "continueBlocker", "draftSnapshot", "toDraftPath", "fromDraftPath", "PATHS"],
  "client/make/captures": ["newCapture", "keepable", "sourceClassFor", "DOWNLOAD_NAME", "CAPTURE_ID"],
  "client/consumer/draft-store": ["validateDraft"],
});

const STYLES = ["marathon", "sleepless", "flow", "pigment"];
const cap = (path, t = 1.5) => M.newCapture({ path, style: "flow", engineVersion: "e1", tSeconds: t, src: "data:image/png;base64,AA", preview: "0x00000001", desc: "d" });

test("the page opens with nothing chosen: path and window are null and Continue says why", () => {
  const s = M.initialState("", STYLES);
  assert.equal(s.path, null);
  assert.equal(s.windowId, null);
  assert.equal(s.style, null);
  assert.equal(s.step, 1);
  assert.match(M.continueBlocker(s), /three ways in/);
});

test("?style= with a known style sets the style only; an unknown one is ignored", () => {
  const known = M.initialState("?style=sleepless", STYLES);
  assert.equal(known.style, "sleepless");
  assert.equal(known.path, null);
  assert.equal(known.windowId, null);
  assert.equal(M.initialState("?style=bogus", STYLES).style, null);
  assert.equal(M.initialState("?style=", STYLES).style, null);
});

test("choosing a path clears the other path's window; coming back to the same path keeps it", () => {
  let s = M.initialState("", STYLES);
  s = M.reduce(s, { type: "path", path: "example" });
  s = M.reduce(s, { type: "window", id: "marathon", path: "example" });
  assert.equal(M.continueBlocker(s), null);
  s = M.reduce(s, { type: "path", path: "import" });
  assert.equal(s.windowId, null);
  assert.match(M.continueBlocker(s), /Import a file/);
  s = M.reduce(s, { type: "window", id: "own-import", path: "import" });
  s = M.reduce(s, { type: "path", path: "import" });
  assert.equal(s.windowId, "own-import");
  s = M.reduce(s, { type: "path", path: "connect" });
  assert.equal(s.windowId, null);
  assert.match(M.continueBlocker(s), /invite-only preview/);
});

test("an unknown path or step is ignored", () => {
  const s = M.initialState("", STYLES);
  assert.equal(M.reduce(s, { type: "path", path: "voice" }), s);
  assert.equal(M.reduce(s, { type: "step", step: 6 }), s);
  assert.equal(M.reduce(s, { type: "step", step: 0 }), s);
  assert.equal(M.reduce(s, { type: "use", index: 0 }), s);
});

test("Use your own data: back to step 1 with nothing chosen; captures are kept with their labels", () => {
  let s = M.initialState("", STYLES);
  s = M.reduce(s, { type: "window", id: "marathon", path: "example" });
  s = M.reduce(s, { type: "step", step: 3 });
  s = M.reduce(s, { type: "capture", capture: cap("example") });
  s = M.reduce(s, { type: "leaveExample" });
  assert.equal(s.path, null);
  assert.equal(s.windowId, null);
  assert.equal(s.step, 1);
  assert.equal(s.captures.length, 1);
  assert.equal(s.captures[0].is_example, true);
});

test("captures carry provenance; an example is never keepable, an own capture is", () => {
  assert.equal(M.sourceClassFor("example"), "sample");
  assert.equal(M.sourceClassFor("import"), "file_import");
  assert.equal(M.sourceClassFor("connect"), "oauth_api");
  const ex = cap("example"), own = cap("import", 2.25);
  assert.deepEqual(Object.keys(ex).sort(), ["capture_id", "desc", "engine_version", "is_example", "preview", "source_class", "src", "style", "t_ms"]);
  assert.equal(ex.is_example, true);
  assert.equal(M.keepable(ex), false);
  assert.equal(M.keepable({ ...own, source_class: "sample" }), false, "a sample source is refused even if the flag says otherwise");
  assert.equal(own.t_ms, 2250);
  assert.equal(M.keepable(own), true);
  assert.notEqual(ex.capture_id, own.capture_id);
  assert.doesNotMatch(ex.capture_id, /0x00000001/, "the id is random, not the preview number");
  // Mixed captures: the latest capture is used, and choosing either keeps both labels.
  let s = M.initialState("", STYLES);
  s = M.reduce(s, { type: "capture", capture: ex });
  s = M.reduce(s, { type: "capture", capture: own });
  assert.equal(s.useCap, 1);
  s = M.reduce(s, { type: "use", index: 0 });
  assert.equal(M.keepable(s.captures[s.useCap]), false);
});

test("the download name is a constant with no number in it", () => {
  assert.equal(M.DOWNLOAD_NAME, "generatedart-piece.png");
});

test("draft snapshot (S06 REL-102 shape): path, style, step-free piece; example stored as sample; raw values refused", () => {
  let s = M.initialState("", STYLES);
  assert.equal(M.draftSnapshot(s, [0.1], {}, "e1"), null, "nothing worth keeping yet");
  s = M.reduce(s, { type: "window", id: "marathon", path: "example" });
  s = M.reduce(s, { type: "style", id: "marathon" });
  const ex = M.draftSnapshot(s, [0, 0.5, 1], { source_class: "sample" }, "e1");
  assert.deepEqual(ex, { entry_path: "sample", is_sample: true, style_id: "marathon", recipe: [0, 0.5, 1], provenance: { source_class: "sample" }, capture_time: null, engine_version: "e1" });
  assert.equal(M.draftSnapshot(s, [0.5, 172.4], {}, "e1"), null, "a value outside 0..1 never reaches the draft");
  assert.equal(M.fromDraftPath(M.toDraftPath("example")), "example");
  for (const p of M.PATHS) assert.equal(M.fromDraftPath(M.toDraftPath(p)), p);
});

test("draft snapshot keeps only the provenance keys S06's LocalDraft accepts (signal_kind for Keep would fail every save)", () => {
  let s = M.initialState("", STYLES);
  s = M.reduce(s, { type: "path", path: "import" });
  s = M.reduce(s, { type: "window", id: "own-import", path: "import" });
  s = M.reduce(s, { type: "style", id: "flow" });
  const snap = M.draftSnapshot(s, [0, 0.4, 1], { source_class: "file_import", signal_kind: "heart_rate", duration_band: "4–8 h", coverage_band: "most", note: 7 }, "e1");
  assert.deepEqual(snap.provenance, { source_class: "file_import", duration_band: "4–8 h", coverage_band: "most" });
  // S06's own check accepts the record the shell builds from it.
  const rec = { ...snap, draft_id: "00000000-0000-4000-8000-000000000000", step: 2, schema_version: 1, updated_at: 1, expires_at: 2 };
  assert.doesNotThrow(() => M.validateDraft(rec));
  assert.throws(() => M.validateDraft({ ...rec, provenance: { ...rec.provenance, signal_kind: "heart_rate" } }), /draft_(unknown_provenance:)?signal_kind/, "v1 never holds a signal_kind (the code is draft_signal_kind once #243 lands)");
});

test("an own capture is pinned to its window's recipe and bands (memory only); an example capture carries none", () => {
  const own = { recipe: [0, 0.5, 1], bands: { signal_kind: "heart_rate", duration_band: "4–8 h", coverage_band: "full" } };
  const c = M.newCapture({ path: "import", style: "flow", engineVersion: "e1", tSeconds: 2, src: "data:,", preview: "0x1", desc: "d", own });
  own.recipe.push(0.2); own.bands.coverage_band = "sparse";
  assert.deepEqual(c.own, { recipe: [0, 0.5, 1], bands: { signal_kind: "heart_rate", duration_band: "4–8 h", coverage_band: "full" } }, "a copy, not the live window");
  const e = M.newCapture({ path: "example", style: "flow", engineVersion: "e1", tSeconds: 2, src: "data:,", preview: "0x1", desc: "d", own });
  assert.equal(e.own, undefined);
  assert.equal(M.keepable(e), false);
});

test("#243 capture_id: the draft names the capture in use only when it is the draft's own piece", () => {
  const recipe = [0.1, 0.5, 0.9];
  const own = { recipe, bands: { signal_kind: "heart_rate", duration_band: "15–60 min", coverage_band: "full" } };
  const v1cap = (o = {}) => M.newCapture({ path: "import", style: "flow", engineVersion: "1.0.0", tSeconds: 2.25, src: "data:,", preview: "p", desc: "d", own, ...o });
  let s = M.reduce(M.reduce(M.initialState("", STYLES), { type: "window", id: "own-import", path: "import" }), { type: "style", id: "flow" });
  const c = v1cap();
  s = M.reduce(s, { type: "capture", capture: c });
  const prov = { source_class: "import", ...own.bands };
  const on = { captureId: true, signalKind: () => false };
  const snap = M.draftSnapshot(s, recipe, prov, "make-preview-1", on, "1.0.0");
  assert.equal(snap.capture_id, c.capture_id);
  assert.equal(snap.capture_time, 2250);
  assert.equal(snap.engine_version, "1.0.0");
  assert.equal(snap.provenance.signal_kind, undefined, "signal_kind only once the store accepts it");
  // The store does not accept capture_id (main before #243): not written.
  assert.equal(M.draftSnapshot(s, recipe, prov, "make-preview-1", { captureId: false, signalKind: () => false }, "1.0.0").capture_id, undefined);
  // Changed input: a capture from another recipe or style is not named.
  assert.equal(M.draftSnapshot(s, [0.2, 0.5, 0.9], prov, "make-preview-1", on, "1.0.0").capture_id, undefined);
  assert.equal(M.draftSnapshot(M.reduce(s, { type: "style", id: "pigment" }), recipe, prov, "make-preview-1", on, "1.0.0").capture_id, undefined);
  // A capture not drawn by the rebuild engine cannot be rebuilt: not named.
  const old = M.reduce(s, { type: "capture", capture: v1cap({ engineVersion: "make-preview-1" }) });
  assert.equal(M.draftSnapshot(old, recipe, prov, "make-preview-1", on, "1.0.0").capture_id, undefined);
  // Multiple captures: the one in use is named.
  const two = M.reduce(s, { type: "capture", capture: v1cap({ tSeconds: 4 }) });
  assert.equal(M.draftSnapshot(two, recipe, prov, "make-preview-1", on, "1.0.0").capture_time, 4000);
  assert.equal(M.draftSnapshot(M.reduce(two, { type: "use", index: 0 }), recipe, prov, "make-preview-1", on, "1.0.0").capture_id, c.capture_id);
  // signal_kind is written once the store accepts it.
  const closed = (k) => ["heart_rate", "sleep_stage", "workout_heart_rate", "other"].includes(k);
  assert.equal(M.draftSnapshot(s, recipe, prov, "make-preview-1", { captureId: true, signalKind: closed }, "1.0.0").provenance.signal_kind, "heart_rate");
  // A kind the store would refuse (a raw picker kind) is left out, so the save still succeeds.
  assert.equal(M.draftSnapshot(s, recipe, { ...prov, signal_kind: "value" }, "make-preview-1", { captureId: true, signalKind: closed }, "1.0.0").provenance.signal_kind, undefined);
});

test("an example capture is never named and never takes a given id; a malformed id is replaced", () => {
  let s = M.reduce(M.reduce(M.initialState("", STYLES), { type: "window", id: "marathon", path: "example" }), { type: "style", id: "marathon" });
  const given = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const ex = M.newCapture({ path: "example", style: "marathon", engineVersion: "1.0.0", tSeconds: 1, src: "data:,", preview: "p", desc: "d", capture_id: given });
  assert.notEqual(ex.capture_id, given);
  s = M.reduce(s, { type: "capture", capture: ex });
  assert.equal(M.draftSnapshot(s, [0, 1], { source_class: "sample" }, "make-preview-1", { captureId: true, signalKind: () => true }, "1.0.0").capture_id, undefined);
  const own = M.newCapture({ path: "import", style: "flow", engineVersion: "1.0.0", tSeconds: 1, src: "data:,", preview: "p", desc: "d", capture_id: given });
  assert.equal(own.capture_id, given);
  const bad = M.newCapture({ path: "import", style: "flow", engineVersion: "1.0.0", tSeconds: 1, src: "data:,", preview: "p", desc: "d", capture_id: "1" });
  assert.match(bad.capture_id, M.CAPTURE_ID);
});

test("build: the /make/ client has no voice, no token balance and no price constants in the new modules", () => {
  const bundle = readFileSync(join(repo, "assets/js/ga-make.js"), "utf8");
  assert.doesNotMatch(bundle, /getUserMedia/);
  assert.doesNotMatch(bundle, /data-entry="voice"/);
  assert.doesNotMatch(bundle, /\/v1\/tokens\/account/);
  const page = readFileSync(join(repo, "make/index.html"), "utf8");
  assert.doesNotMatch(page, /data-balance/);
  assert.doesNotMatch(page, /data-entry="voice"|getUserMedia/);
  assert.equal((page.match(/<button[^>]*data-path="(connect|import|example)"[^>]*aria-pressed="false"/g) || []).length, 3);
  // The price grep of #48 covers the new modules here; make.ts's FORM_DEFS prices are removed by the
  // catalogue landing (#178, REL-401 #36), which the issue says may land first.
  for (const f of readdirSync(join(api, "client/make")).filter((n) => /^(state|captures|entry)\.ts$/.test(n))) {
    const src = readFileSync(join(api, "client/make", f), "utf8");
    assert.doesNotMatch(src, /CHF|\bprice\b\s*[:=]\s*\d/, f);
  }
});
