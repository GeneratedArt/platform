// REL-508 (#86) /verify/ and the order page's certificate title: pure model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/verify/model.ts", "verify-model");
const ID = "GA-C-0123456789ABCDEFG";
const valid = { status: "valid", certificate_id: ID, title: null, edition: "1 of 1", product: { name: "Giclée print", size_label: "30 × 40 cm", paper: "Matte" }, order_month: "2026-12" };

test("normalise: case, spaces and dashes do not matter; I/L/O read as 1/1/0; example ids keep their prefix", () => {
  assert.equal(M.normaliseId(" ga-c-0123 4567 89ab cdefg "), ID);
  assert.equal(M.normaliseId("GAC0123456789ABCDEFG"), ID);
  assert.equal(M.normaliseId("ga‐c‐O123456789abcdefg"), ID, "a typographic hyphen and a letter O");
  assert.equal(M.normaliseId("GA-C-I23456789ABCDEFG"), "GA-C-123456789ABCDEFG");
  assert.equal(M.normaliseId("ga example c 0001"), M.EXAMPLE_ID);
  assert.ok(M.looksLikeId(ID));
  assert.ok(M.looksLikeId(M.EXAMPLE_ID));
  assert.ok(!M.looksLikeId("GA-C-SHORT"));
});

test("outcomes: one per answer; a 404 is notfound while issuing, notissued when the registry is closed", () => {
  assert.equal(M.outcomeOf(200, valid, ID, true).kind, "found");
  assert.deepEqual(M.outcomeOf(200, { status: "revoked", certificate_id: ID }, ID, true), { kind: "revoked", id: ID });
  assert.deepEqual(M.outcomeOf(200, { status: "example" }, M.EXAMPLE_ID, false), { kind: "example" });
  assert.deepEqual(M.outcomeOf(404, { error: "not_found" }, ID, true), { kind: "notfound", shown: ID });
  assert.deepEqual(M.outcomeOf(404, { error: "not_found" }, ID, null), { kind: "notfound", shown: ID });
  assert.deepEqual(M.outcomeOf(404, { error: "not_found" }, ID, false), { kind: "notissued" });
  assert.deepEqual(M.outcomeOf(429, { error: "rate_limited", reset_at: 99 }, ID, true), { kind: "limited", resetAt: 99 });
  assert.deepEqual(M.outcomeOf(0, null, ID, true), { kind: "failed", offline: true });
  assert.deepEqual(M.outcomeOf(500, {}, ID, true), { kind: "failed", offline: false });
  // a 200 of an unknown shape is never shown as valid
  assert.equal(M.outcomeOf(200, { status: "valid" }, ID, true).kind, "failed");
});

test("found rows are the registry's fields only, title falls back to Untitled piece; the example shows title, edition, print and order month", () => {
  assert.deepEqual(M.foundRows(valid).map(([k]) => k), ["certificate", "status", "edition", "print", "size", "paper", "order month", "issued by"]);
  assert.equal(M.foundRows(valid)[2][1], "1 of 1 · one print exists");
  assert.equal(M.UNTITLED, "Untitled piece");
  assert.deepEqual(M.EXAMPLE_ROWS.map(([k]) => k), ["edition", "print", "size", "paper", "order month"]);
  assert.match(M.EXAMPLE_ROWS.at(-1)[1], /example/);
});

test("copy: design strings; nothing but found says valid; notissued and example never claim a certificate", () => {
  assert.equal(M.copyOf({ kind: "default" }).heading, "Check a certificate.");
  assert.equal(M.copyOf({ kind: "found", cert: valid }).box, `${ID} was issued by GeneratedArt for one print.`);
  assert.equal(M.copyOf({ kind: "notfound", shown: ID }).heading, "No certificate has this number.");
  const ni = M.copyOf({ kind: "notissued" });
  assert.equal(ni.heading, "Certificates are not issued yet.");
  assert.equal(ni.box, "No certificate has been issued yet, so no certificate number is valid today. A number shown to you before the registry opens did not come from us.");
  for (const o of [{ kind: "notissued" }, { kind: "example" }, { kind: "revoked", id: ID }, { kind: "notfound", shown: ID }, { kind: "limited", resetAt: null }, { kind: "failed", offline: false }]) {
    const c = M.copyOf(o);
    assert.doesNotMatch(`${c.heading} ${c.box}`, /certificate is valid|was issued by GeneratedArt|^Valid$/, o.kind);
  }
  assert.match(M.copyOf({ kind: "example" }).box, /No print has this number/);
});

test("title rules match the server's titleOk; failures in words", () => {
  for (const ok of ["Morning 7", "x".repeat(60), "  padded  "]) assert.equal(M.titleError(ok), null, ok);
  for (const bad of ["", "   ", "x".repeat(61), "<b>hi</b>", "line\nbreak", "a &amp; b"]) assert.ok(M.titleError(bad), JSON.stringify(bad));
  assert.match(M.TITLE_WARNING, /Anyone with the certificate number can read this title/);
  assert.match(M.TITLE_WARNING, /dates, times or readings/);
  assert.match(M.titleFailure(409, "revoked"), /withdrawn/);
  assert.match(M.titleFailure(403, "member_required"), /Sign in/);
  assert.match(M.titleFailure(0, "offline"), /offline/);
});
