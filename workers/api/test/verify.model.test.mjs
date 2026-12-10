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

// #86 / S07 #259: client format parity with the server's certificate ids. The client only
// checks the shape (the check character is the server's to judge, and a wrong one is answered
// as not found), so it must accept every id the server can issue, in any way a buyer may type
// it, and normalise each to exactly the issued id. Uses S07's own issue.ts; no backend change.
const ISSUE = await loadModule("src/certificates/issue.ts", "cert-issue");
test("format parity: every server-issued id is accepted and normalised back to itself from typed variants", () => {
  assert.equal(ISSUE.CERT_RE.source, "^GA-C-[0-9A-HJKMNP-TV-Z]{17}$", "the server's id shape this client is written against");
  let seed = 7;
  const rnd = (n) => Uint8Array.from({ length: n }, () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255);
  for (let i = 0; i < 2000; i++) {
    const id = ISSUE.newCertificateId(rnd);
    assert.ok(ISSUE.validCertificateId(id), `the server accepts its own id ${id}`);
    assert.ok(M.looksLikeId(id), `the client accepts ${id}`);
    const body = id.slice(5);
    const typed = [
      id.toLowerCase(),
      ` ${id} `,
      `GA C ${body.match(/.{1,4}/g).join(" ")}`,
      `ga‐c‐${body.toLowerCase()}`,
      `GAC${body}`,
      `GA-C-${body.replace(/1/g, "l").replace(/0/g, "O")}`,
    ];
    for (const t of typed) assert.equal(M.normaliseId(t), id, `${JSON.stringify(t)} → ${id}`);
  }
});
// Whether a typo is caught is the server's check character (#259, S07's tests); the client's part
// is only to pass every same-shape number on to it rather than judge it locally.
test("format parity: a one-character typo keeps the shape, so the client sends it on for the server's check", () => {
  const id = ISSUE.newCertificateId(() => new Uint8Array(16).fill(42));
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let tried = 0;
  for (let p = 5; p < id.length; p++) for (const ch of alphabet) {
    if (ch === id[p]) continue;
    const typo = id.slice(0, p) + ch + id.slice(p + 1);
    assert.ok(M.looksLikeId(typo), "the client sends it, it does not judge the check character");
    assert.equal(M.normaliseId(typo), typo);
    tried++;
  }
  assert.equal(tried, 17 * 31);
});

// #259 keeps version-1 ids (the earlier check character) resolvable: the server looks up both. The
// client must not refuse any id the server would look up. Runs where #259 is present (its
// `lookupCertificateId`); without it the server accepts only `validCertificateId`, checked above.
test("format parity: every id the server would look up (version 1 or 2) is sent unchanged by the client", (t) => {
  const lookup = ISSUE.lookupCertificateId ?? ISSUE.validCertificateId;
  if (!ISSUE.lookupCertificateId) t.diagnostic("no lookupCertificateId on this tree (#259 not present): checking validCertificateId");
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let seed = 11, looked = 0, versions = new Set();
  const pick = () => alphabet[((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) % 32];
  for (let i = 0; i < 20000; i++) {
    const id = "GA-C-" + Array.from({ length: 17 }, pick).join("");
    if (!lookup(id)) continue;
    looked++;
    if (ISSUE.certificateIdVersion) versions.add(ISSUE.certificateIdVersion(id));
    assert.ok(M.looksLikeId(id), `the client sends ${id}`);
    assert.equal(M.normaliseId(id.toLowerCase()), id);
  }
  assert.ok(looked > 400, `enough ids the server looks up (${looked})`);
  if (ISSUE.certificateIdVersion) assert.deepEqual([...versions].sort(), [1, 2], "both versions were exercised");
});
