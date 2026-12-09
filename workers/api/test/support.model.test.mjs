// REL-507 (#85) /support/ client model: validation, photo checks, redraw size, refusals in words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/support/model.ts", "support-model");
const base = { orderBound: true, reason: "damage", description: "The corner is bent.", email: "", signedInEmail: true, photos: 0 };

test("the six reasons follow the board, in order", () => {
  assert.deepEqual(M.ORDER_REASONS.map((r) => r.label), ["It arrived damaged", "The print has a fault", "It is not what I ordered", "It has not arrived", "A refund has not reached me", "Something else"]);
});

test("validation: reason only for an order; description 1..2000; email when not signed in; at most four photos", () => {
  assert.deepEqual(M.supportErrors(base), []);
  assert.deepEqual(M.supportErrors({ ...base, reason: "" }).map((e) => e.field), ["reason"]);
  assert.deepEqual(M.supportErrors({ ...base, orderBound: false, reason: "" }), []);
  assert.equal(M.supportErrors({ ...base, description: "  " })[0].message, "Describe what happened in a sentence or two.");
  assert.equal(M.supportErrors({ ...base, orderBound: false, description: "" })[0].message, "Write your question.");
  assert.match(M.supportErrors({ ...base, description: "x".repeat(2001) })[0].message, /2000 characters\. It is 2001 now\./);
  assert.equal(M.supportErrors({ ...base, signedInEmail: false })[0].message, "Enter the email address we should reply to.");
  assert.equal(M.supportErrors({ ...base, signedInEmail: false, email: "nope" })[0].message, "Enter an email address like name@example.com.");
  assert.deepEqual(M.supportErrors({ ...base, signedInEmail: false, email: "a@example.test" }), []);
  assert.match(M.supportErrors({ ...base, photos: 5 })[0].message, /Remove 1\./);
  assert.deepEqual(M.supportErrors({ ...base, reason: "", description: "", signedInEmail: false, photos: 6 }).map((e) => e.field), ["reason", "description", "email", "photos"]);
});

test("photo checks before reading: type, 10 MB, empty, fifth photo; HEIC by extension when the browser gives no type", () => {
  assert.equal(M.photoProblem({ name: "a.jpg", type: "image/jpeg", size: 1000 }, 0), null);
  assert.equal(M.photoProblem({ name: "a.HEIC", type: "", size: 1000 }, 0), null);
  assert.equal(M.photoProblem({ name: "a.gif", type: "image/gif", size: 1000 }, 0), "a.gif is not a JPEG, PNG or HEIC photo.");
  assert.equal(M.photoProblem({ name: "big.jpg", type: "image/jpeg", size: 10 * 1024 * 1024 + 1 }, 0), "big.jpg is larger than 10 MB.");
  assert.equal(M.photoProblem({ name: "z.png", type: "image/png", size: 0 }, 0), "z.png is empty.");
  assert.equal(M.photoProblem({ name: "a.jpg", type: "image/jpeg", size: 1 }, 4), "You can add up to 4 photos.");
});

test("redraw size: long side at most 2400, aspect kept, never upscaled", () => {
  assert.deepEqual(M.scaleTo(3000, 2000), { w: 2400, h: 1600 });
  assert.deepEqual(M.scaleTo(2000, 4800), { w: 1000, h: 2400 });
  assert.deepEqual(M.scaleTo(800, 600), { w: 800, h: 600 });
});

test("refusals in words, each with a next step; offline keeps the report", () => {
  for (const [st, code, re] of [[409, "issue_limit", /three open reports/], [413, "too_large", /too large/], [415, "unsupported_type", /add a JPEG/], [404, "not_found", /Sign in with the email/], [429, "rate_limited", /several reports today/], [0, "offline", /Nothing was sent/], [500, "error", /Nothing was lost/]]) assert.match(M.supportFailure(st, code).message, re, code);
  assert.equal(M.supportFailure(413, "too_large").field, "photos");
});

test("sent report: only a well-formed reference is restored after reload", () => {
  assert.deepEqual(M.parseSent(JSON.stringify({ reference: "GA-R-0001", reason: "damage", photos: 1, order_number: "GA-1", reply_to: "a@example.test" })).reference, "GA-R-0001");
  for (const bad of [null, "{", JSON.stringify({ reference: "<script>" }), JSON.stringify({})]) assert.equal(M.parseSent(bad), null);
});

test("next steps carry the board's verbatim keep-the-packaging line for an order", () => {
  assert.ok(M.nextSteps(true).includes("Keep the print and its packaging. Do not send anything back before we ask; we tell you if we need it."));
  assert.equal(M.nextSteps(false).length, 3);
});
