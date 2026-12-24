// REL-306 (#52), S06 draft side: who a Keep Idempotency-Key belongs to
// (client/consumer/keep-scope.ts) and the LocalDraft v1 → v2 schema
// (client/consumer/draft-store.ts). Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { loadModule } from "./helpers/app.mjs";

const K = await loadModule("client/consumer/keep-scope.ts", "keep-scope");
const D = await loadModule("client/consumer/draft-store.ts", "draft-store");

class MemStore {
  m = new Map();
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
const member = (id) => ({ account: { id, kind: "member" } });
const guest = (id) => ({ account: { id, kind: "guest" } });
const mint = (s, capture) => { const v = randomUUID(); s.setItem(K.KEEP_KEY_PREFIX + capture, v); return v; };

test("reload with the same member: the capture's key is kept and replayed", async () => {
  const s = new MemStore();
  assert.equal(await K.bindKeepKeys(member("acc_a"), s), "adopted");
  const key = mint(s, "cap-1");
  assert.equal(await K.bindKeepKeys(member("acc_a"), s), "kept");
  assert.equal(s.getItem("ga.keep.cap-1"), key);
});

test("guest upgrade (same id) and guest merged into an existing member (new id): a key minted as a guest moves with them", async () => {
  for (const memberId of ["acc_g", "acc_existing"]) {
    const s = new MemStore();
    assert.equal(await K.bindKeepKeys(guest("acc_g"), s), "kept", "a guest records no owner");
    const key = mint(s, "cap-g");
    assert.equal(s.getItem(K.KEEP_OWNER_KEY), null);
    assert.equal(await K.bindKeepKeys(member(memberId), s), "adopted");
    assert.equal(s.getItem("ga.keep.cap-g"), key, "no piece exists behind a guest key, so it is safe to keep");
  }
});

test("a second capture has its own key; binding never merges or reuses keys", async () => {
  const s = new MemStore();
  await K.bindKeepKeys(member("acc_a"), s);
  const k1 = mint(s, "cap-1");
  const k2 = mint(s, "cap-2");
  assert.notEqual(k1, k2);
  await K.bindKeepKeys(member("acc_a"), s);
  assert.deepEqual([s.getItem("ga.keep.cap-1"), s.getItem("ga.keep.cap-2")], [k1, k2]);
});

test("sign-out forgets every key; other tab state (sign-in challenge) is left alone", async () => {
  const s = new MemStore();
  await K.bindKeepKeys(member("acc_a"), s);
  mint(s, "cap-1");
  mint(s, "cap-2");
  s.setItem("ga.signin", "{}");
  assert.equal(K.forgetKeepKeys(s), 2);
  assert.deepEqual([...s.m.keys()], ["ga.signin"]);
  // A session that ended without the button: the next page load forgets too.
  await K.bindKeepKeys(member("acc_a"), s);
  mint(s, "cap-3");
  assert.equal(await K.bindKeepKeys(null, s), "forgot");
  assert.equal(s.getItem("ga.keep.cap-3"), null);
});

test("a different member in the same tab never gets the first member's keys", async () => {
  const s = new MemStore();
  await K.bindKeepKeys(member("acc_a"), s);
  mint(s, "cap-shared");
  assert.equal(await K.bindKeepKeys(member("acc_b"), s), "forgot");
  assert.equal(s.getItem("ga.keep.cap-shared"), null, "A's key is gone before B can keep the same capture");
  assert.equal(s.getItem(K.KEEP_OWNER_KEY), await K.ownerTag("acc_b"));
  // A guest interlude after B does not reset B's ownership.
  mint(s, "cap-b");
  assert.equal(await K.bindKeepKeys(guest("acc_g2"), s), "kept");
  assert.equal(await K.bindKeepKeys(member("acc_a"), s), "forgot");
  assert.equal(s.getItem("ga.keep.cap-b"), null);
});

test("the owner tag is a truncated hash, never the account id; blocked storage is a no-op", async () => {
  const tag = await K.ownerTag("acc_visible_id");
  assert.match(tag, /^[0-9a-f]{24}$/);
  assert.ok(!tag.includes("acc_visible_id"));
  const broken = { length: 1, key() { throw new Error("blocked"); }, getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  assert.equal(await K.bindKeepKeys(member("acc_a"), broken), "none");
  assert.equal(K.forgetKeepKeys(broken), 0);
  assert.equal(await K.bindKeepKeys(member("acc_a"), null), "none");
});

// ── LocalDraft schema v1 → v2 ───────────────────────────────────────────
const base = (over = {}) => ({
  draft_id: randomUUID(), schema_version: 2, entry_path: "import", is_sample: false, style_id: "flow", step: 3,
  recipe: [0.1, 0.5, 0.9], provenance: { source_class: "import" }, capture_time: 12, engine_version: "1.0.0",
  updated_at: 1, expires_at: 2, ...over,
});

test("LocalDraft: a version 1 record (no capture_id) is still valid; version 2 carries a random capture_id", () => {
  const { capture_id: _, ...v1 } = base({ schema_version: 1 });
  assert.doesNotThrow(() => D.validateDraft(v1));
  assert.doesNotThrow(() => D.validateDraft(base({ capture_id: randomUUID() })));
  assert.doesNotThrow(() => D.validateDraft(base()), "capture_id stays optional in v2");
  assert.doesNotThrow(() => D.validateDraft(base({ capture_id: "0123456789abcdef0123456789abcdef" })), "S03's fallback id (no crypto.randomUUID)");
  assert.equal(D.SCHEMA_VERSION, 2);
  assert.equal(D.DB_VERSION, 1, "the IndexedDB store is unchanged: existing drafts are kept");
});

test("LocalDraft: capture_id must be a random id (UUIDv4 or 32 hex) on a version 2 record; anything else is refused", () => {
  assert.throws(() => D.validateDraft(base({ schema_version: 1, capture_id: randomUUID() })), /draft_capture_id/);
  for (const bad of ["cap-1", "00000000-0000-0000-0000-000000000000", "0123456789ABCDEF0123456789ABCDEF", 42, ""]) {
    assert.throws(() => D.validateDraft(base({ capture_id: bad })), /draft_capture_id/, String(bad));
  }
  assert.throws(() => D.validateDraft(base({ schema_version: 3 })), /draft_schema_version/);
  assert.throws(() => D.validateDraft(base({ keep_key: randomUUID() })), /draft_unknown_field:keep_key/, "the Keep key itself never goes into the device store");
});

test("LocalDraft: provenance.signal_kind is the server's closed list only (no column name, unit, device or reading), v2 only", async () => {
  const { CONNECT_KINDS } = await loadModule("src/signals/schema.ts", "signals-schema");
  assert.deepEqual([...D.DRAFT_SIGNAL_KINDS], [...CONNECT_KINDS, "other"], "pinned to the server's KEEP_SIGNAL_KINDS");
  for (const k of D.DRAFT_SIGNAL_KINDS) assert.doesNotThrow(() => D.validateDraft(base({ provenance: { source_class: "import", signal_kind: k } })), k);
  for (const bad of ["value", "bpm", "Heart Rate", "steps", "Apple Watch", "2026-12-09", "72", 72, null]) {
    assert.throws(() => D.validateDraft(base({ provenance: { source_class: "import", signal_kind: bad } })), /draft_signal_kind/, String(bad));
  }
  assert.throws(() => D.validateDraft(base({ schema_version: 1, provenance: { signal_kind: "heart_rate" } })), /draft_signal_kind/, "a v1 record never carried it");
  assert.doesNotThrow(() => D.validateDraft(base({ provenance: { source_class: "import" } })), "optional: older v2 drafts without it stay valid");
  assert.throws(() => D.validateDraft(base({ provenance: { device: "x" } })), /draft_unknown_provenance:device/);
});

test("LocalDraft: raw source readings can never be stored: no series field, no raw values, at most 600 normalised points", () => {
  for (const field of ["series", "readings", "samples", "raw", "rows", "timestamps"]) {
    assert.throws(() => D.validateDraft(base({ [field]: [72, 75, 80] })), new RegExp(`draft_unknown_field:${field}`), field);
  }
  assert.throws(() => D.validateDraft(base({ recipe: [62, 71, 88] })), /draft_recipe_not_normalised/, "beats per minute are not a recipe");
  assert.throws(() => D.validateDraft(base({ recipe: [0.5, -0.1] })), /draft_recipe_not_normalised/);
  assert.throws(() => D.validateDraft(base({ recipe: [0.5, Number.NaN] })), /draft_recipe_not_normalised/);
  assert.throws(() => D.validateDraft(base({ recipe: ["0.5"] })), /draft_recipe_not_normalised/);
  assert.throws(() => D.validateDraft(base({ recipe: Array(D.MAX_RECIPE_POINTS + 1).fill(0.5) })), /draft_recipe_too_long/);
  assert.doesNotThrow(() => D.validateDraft(base({ recipe: Array(D.MAX_RECIPE_POINTS).fill(0.5) })));
  for (const k of ["unit", "device", "start_time", "column"]) {
    assert.throws(() => D.validateDraft(base({ provenance: { source_class: "import", [k]: "x" } })), new RegExp(`draft_unknown_provenance:${k}`), k);
  }
});

test("a Keep waiting for a sign-in: taken once; finished only for the member it was pressed by; sign-out forgets it", async () => {
  const A = { account: { id: "member-a", kind: "member" } }, B = { account: { id: "member-b", kind: "member" } };
  const s = new MemStore(), a = await K.ownerTag("member-a");
  const intent = { capture_id: "c1", policy_version: "1", ticked: ["keep_recipe"], from: null };
  K.saveKeepIntent(intent, s);
  assert.doesNotMatch(s.getItem(K.KEEP_INTENT_KEY), /member|@/);
  await K.signKeepIntent(A, s);
  assert.deepEqual(K.takeKeepIntent(s), { ...intent, to: a });
  assert.equal(K.takeKeepIntent(s), null, "once");
  K.saveKeepIntent({ ...intent, from: a }, s);
  await K.signKeepIntent(B, s);
  assert.equal(K.takeKeepIntent(s).to, undefined, "another member is never named");
  K.saveKeepIntent({ ...intent, from: a, to: "forged" }, s);
  await K.signKeepIntent(null, s);
  assert.equal(K.takeKeepIntent(s).to, undefined, "no session, no name");
  s.setItem(K.KEEP_INTENT_KEY, JSON.stringify({ ...intent, ticked: undefined }));
  assert.equal(K.takeKeepIntent(s), null, "without the boxes that were ticked it stands for nothing");
  K.saveKeepIntent(intent, s);
  K.forgetKeepKeys(s);
  assert.equal(K.takeKeepIntent(s), null);
});
