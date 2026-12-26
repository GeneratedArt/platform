// REL-308 (#54) placement model: crop bounds match the API (REL-307
// validateCrop), keys, readout, saved state and the continue rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/proof/model.ts", "proof-model");
const S = await loadModule("src/masters/service.ts", "proof-model-service");

test("every crop the page can produce is one the API accepts", () => {
  let c = { ...M.IDENTITY };
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "-", "0", "="];
  let seed = 7;
  for (let i = 0; i < 2000; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const r = M.keyAction(c, keys[seed % keys.length], (seed >> 8) % 2 === 1);
    c = r.crop;
    assert.deepEqual(S.validateCrop(c), c, JSON.stringify(c));
  }
});

test("keys: arrows move by 5 (20 with Shift) thousandths, plus/minus scale by 10, 0 centres", () => {
  const z = { x: 100, y: 100, scale: 1200 };
  assert.deepEqual(M.keyAction(z, "ArrowRight", false).crop, { x: 95, y: 100, scale: 1200 });
  assert.deepEqual(M.keyAction(z, "ArrowLeft", true).crop, { x: 120, y: 100, scale: 1200 });
  assert.deepEqual(M.keyAction(z, "ArrowDown", false).crop, { x: 100, y: 95, scale: 1200 });
  assert.equal(M.keyAction(z, "+", false).crop.scale, 1210);
  assert.equal(M.keyAction(z, "-", false).crop.scale, 1190);
  assert.deepEqual(M.keyAction(z, "0", false).crop, { x: 100, y: 100, scale: 1200 });
  assert.equal(M.keyAction(z, "a", false).handled, false);
  // at the identity the artwork cannot move or shrink: it must cover the sheet
  assert.deepEqual(M.keyAction(M.IDENTITY, "ArrowLeft", true).crop, M.IDENTITY);
  assert.deepEqual(M.keyAction(M.IDENTITY, "-", false).crop, M.IDENTITY);
  assert.equal(M.keyAction({ x: 0, y: 0, scale: 4000 }, "+", false).crop.scale, 4000);
});

test("scaling keeps the centre of the sheet on the same point of the artwork", () => {
  const c = M.scaleArtwork(M.centred({ x: 0, y: 0, scale: 2000 }), 10);
  assert.deepEqual(c, { x: 505, y: 505, scale: 2010 });
});

test("readout says the position in words; equal placements are equal", () => {
  assert.equal(M.readout(M.IDENTITY), "The artwork is 100.0% of the sheet. It fills the sheet exactly. Nothing is cut off.");
  assert.equal(M.readout({ x: 50, y: 0, scale: 1100 }),
    "The artwork is 110.0% of the sheet. Cut off: 4.5% at the left, 4.5% at the right, 0.0% at the top, 9.1% at the bottom. Part of the artwork is cut off.");
  assert.ok(M.sameCrop({ x: 1, y: 2, scale: 1003 }, { scale: 1003, y: 2, x: 1 }));
  assert.deepEqual(M.artworkBox({ x: 50, y: 20, scale: 1100 }), { width: 110, height: 110, left: -5, top: -2 });
});

test("saved state: only well-formed, in-bounds crops and uuid proof ids are restored", () => {
  assert.equal(M.storageKey("abc"), "ga.proof.abc");
  const ok = M.parseSaved(JSON.stringify({ variant_id: "var_giclee_30x40", crop: { x: 10, y: 0, scale: 1100 }, proof_id: "0b7c3f2e-6a1d-4c8e-9f00-1234567890ab" }));
  assert.deepEqual(ok.crop, { x: 10, y: 0, scale: 1100 });
  assert.equal(M.parseSaved(JSON.stringify({ crop: { x: 10, y: 0, scale: 1000 } })), null);
  assert.equal(M.parseSaved(JSON.stringify({ crop: { x: 1.5, y: 0, scale: 1100 } })), null);
  assert.equal(M.parseSaved("{"), null);
  assert.equal(M.parseSaved(JSON.stringify({ crop: M.IDENTITY, proof_id: "../x" })).proof_id, null);
});

test("proof view and continue rule: only an approved proof of this placement continues", () => {
  const A = { x: 0, y: 0, scale: 1000 }, B = { x: 5, y: 0, scale: 1100 };
  const p = (state) => ({ id: "p", version: 2, state, crop: A });
  assert.equal(M.proofView(A, null), "none");
  assert.equal(M.proofView(A, p("rendering")), "queued");
  assert.equal(M.proofView(A, p("ready")), "ready");
  assert.equal(M.proofView(A, p("approved")), "approved");
  assert.equal(M.proofView(B, p("approved")), "changed");
  assert.equal(M.continueBlock("approved", p("approved")), null);
  assert.match(M.continueBlock("changed", p("approved")), /Needs a new proof: this is not the placement in Proof 2/);
  assert.match(M.continueBlock("ready", p("ready")), /Approve the proof first/);
});

test("prices are formatted from minor units, never computed", () => {
  assert.equal(M.formatPrice(8900, "EUR", "en-IE"), "€89.00");
  assert.equal(M.formatPrice(8900, "JPY", "en-US"), "¥8,900");
});

test("catalogInsetPct: safe inset from the catalogue variant as sheet percentages; null when absent or nonsense", () => {
  const r = M.catalogInsetPct({ sheet_mm: { w: 300, h: 400 }, safe_inset_mm: 5 });
  assert.ok(Math.abs(r.x - 5 / 3) < 1e-9 && Math.abs(r.y - 1.25) < 1e-9);
  for (const v of [null, {}, { sheet_mm: { w: 300, h: 400 } }, { safe_inset_mm: 5 }, { sheet_mm: { w: 0, h: 400 }, safe_inset_mm: 5 }, { sheet_mm: { w: 300, h: 400 }, safe_inset_mm: -1 }, { sheet_mm: { w: 300, h: 400 }, safe_inset_mm: 150 }])
    assert.equal(M.catalogInsetPct(v), null);
});

test("proofHeading: only a finished proof is there to check; no promised time", () => {
  assert.equal(M.proofHeading("ready", 1).heading, "Check the proof before you order.");
  for (const v of ["queued", "failed", "changed"]) {
    const h = M.proofHeading(v, 2);
    assert.doesNotMatch(h.heading + h.lead, /Check the proof|Look at the crop|minute|hour|line/, v);
  }
  assert.match(M.proofHeading("changed", 2, false).lead, /another print after Proof 2/);
  assert.equal(M.proofView(M.IDENTITY, { id: "x", version: 1, state: "approved", crop: M.IDENTITY }, false), "changed", "a proof of another print");
});

test("quotaText: says which limit it is, and only that", () => {
  assert.match(M.quotaText("render_in_progress"), /one at a time/);
  assert.match(M.quotaText("hourly_limit"), /in an hour/);
  assert.doesNotMatch(M.quotaText(undefined), /one at a time|hour/);
});
