// REL-507 (#85) /support/ client model: validation, photo checks, redraw size, refusals in words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const M = await loadModule("client/support/model.ts", "support-model");
const base = { orderBound: true, reason: "damage", description: "The corner is bent.", email: "", signedInEmail: true, photos: 0 };

test("the board's reasons, in order, with returns before \"Something else\"; each maps to a #215 category", () => {
  assert.deepEqual(M.ORDER_REASONS.map((r) => r.label), ["It arrived damaged", "The print has a fault", "It is not what I ordered", "It has not arrived", "I want to return it", "A refund has not reached me", "Something else"]);
  const cats = new Set(["damaged", "wrong_item", "not_arrived", "quality", "return", "order_question", "privacy", "other"]);
  for (const r of [...M.ORDER_REASONS.map((x) => x.reason), "question"]) assert.ok(cats.has(M.CATEGORY[r]), r);
  assert.deepEqual([M.CATEGORY.damage, M.CATEGORY.fault, M.CATEGORY.not_received, M.CATEGORY.return, M.CATEGORY.refund_missing, M.CATEGORY.question], ["damaged", "quality", "not_arrived", "return", "order_question", "other"]);
});

test("validation: reason only for an order; description 1..2000; email only for a question without a session; at most four photos", () => {
  assert.deepEqual(M.supportErrors(base), []);
  assert.deepEqual(M.supportErrors({ ...base, reason: "" }).map((e) => e.field), ["reason"]);
  assert.deepEqual(M.supportErrors({ ...base, orderBound: false, reason: "" }), []);
  assert.equal(M.supportErrors({ ...base, description: "  " })[0].message, "Describe what happened in a sentence or two.");
  assert.equal(M.supportErrors({ ...base, orderBound: false, description: "" })[0].message, "Write your question.");
  assert.match(M.supportErrors({ ...base, description: "x".repeat(2001) })[0].message, /2000 characters\. It is 2001 now\./);
  const q = { ...base, orderBound: false, reason: "" };
  assert.deepEqual(M.supportErrors({ ...base, signedInEmail: false }), [], "an order report replies to the account (#215 sends no contact_email)");
  assert.equal(M.supportErrors({ ...q, signedInEmail: false })[0].message, "Enter the email address we should reply to.");
  assert.equal(M.supportErrors({ ...q, signedInEmail: false, email: "nope" })[0].message, "Enter an email address like name@example.com.");
  assert.deepEqual(M.supportErrors({ ...q, signedInEmail: false, email: "a@example.test" }), []);
  assert.match(M.supportErrors({ ...base, photos: 5 })[0].message, /Remove 1\./);
  assert.deepEqual(M.supportErrors({ ...base, reason: "", description: "", signedInEmail: false, photos: 6 }).map((e) => e.field), ["reason", "description", "photos"]);
  assert.deepEqual(M.supportErrors({ ...q, description: "", signedInEmail: false }).map((e) => e.field), ["description", "email"]);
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

test("#215 refusals in words, each with a next step; offline keeps the report", () => {
  for (const [st, code, re] of [[409, "photo_not_yours", /sent again/], [409, "order_not_paid", /not been paid/], [409, "idempotency_mismatch", /Send again to add this one/], [403, "turnstile_failed", /by a person/], [401, "unauthenticated", /Sign in with the email you ordered with/], [413, "too_large", /too large/], [415, "unsupported_type", /add a JPEG/], [404, "not_found", /Sign in with the email/], [429, "rate_limited", /several reports today/], [0, "offline", /Nothing was sent/], [500, "error", /Nothing was lost/]]) assert.match(M.supportFailure(st, code).message, re, code);
  assert.equal(M.supportFailure(413, "too_large").field, "photos");
  assert.match(M.supportFailure(404, "not_found", undefined, false).message, /cannot be sent from this page right now/, "intake off: no order wording for a question");
  assert.match(M.supportFailure(503, "turnstile_unconfigured", undefined, false).message, /Nothing was sent/);
  assert.equal(M.supportFailure(409, "photo_not_yours").reupload, true);
  assert.deepEqual([M.supportFailure(400, "invalid_input", "photo_ids").field, M.supportFailure(400, "invalid_input", "contact_email").field, M.supportFailure(400, "invalid_input", "category").field], ["photos", "email", "reason"]);
  assert.equal(M.UPLOAD_BYTES_MAX, 8 * 1024 * 1024);
});

test("#215 next_steps codes: the page's words, unknown codes dropped, a reply time only when the server gives one", () => {
  assert.deepEqual(M.stepsAfter(["we_review", "nope", "reply_by_email"], null), ["We read your report and look at any photos.", "We reply by email."]);
  assert.deepEqual(M.stepsAfter(["reply_by_email"], 3), ["We reply by email within 3 days."]);
  assert.deepEqual(M.stepsAfter(["reply_by_email"], 1), ["We reply by email within 1 day."]);
  for (const c of ["we_review", "track_on_order_page", "carrier_check", "resolution_by_reprint_or_refund_if_eligible", "outside_window_policy_applies", "privacy_request_route", "reply_by_email"]) assert.equal(M.stepsAfter([c], null).length, 1, c);
  assert.ok(!M.stepsAfter(["resolution_by_reprint_or_refund_if_eligible"], null)[0].match(/we (will )?(reprint|refund) it/i), "no promise of a reprint or refund");
  assert.ok(!/\d/.test(M.nextSteps(true).join(" ") + M.nextSteps(false).join(" ")), "no number of days before the owner sets #56");
  assert.match("sup_" + "a".repeat(32), M.KEY_RE);
});

test("sent report: only a well-formed reference is restored after reload", () => {
  const ok = M.parseSent(JSON.stringify({ reference: "SR-0123456789", reason: "damage", photos: 1, order_number: "GA-1", reply_to: "a@example.test", steps: ["we_review", 7], reply_within_days: null }));
  assert.equal(ok.reference, "SR-0123456789");
  assert.deepEqual(ok.steps, ["we_review"]);
  assert.equal(ok.order_id, null);
  assert.equal(M.parseSent(JSON.stringify({ reference: "SR-0123456789", order_id: "ord_1" })).order_id, "ord_1");
  assert.equal(new Set([M.keySlot(null), M.keySlot("ord_1"), M.keySlot("ord_2")]).size, 3, "one kept key per order");
  for (const bad of [null, "{", JSON.stringify({ reference: "<script>" }), JSON.stringify({ reference: "GA-R-0001" }), JSON.stringify({})]) assert.equal(M.parseSent(bad), null);
});

test("next steps carry the board's verbatim keep-the-packaging line for an order", () => {
  assert.ok(M.nextSteps(true).includes("Keep the print and its packaging. Do not send anything back before we ask; we tell you if we need it."));
  assert.equal(M.nextSteps(false).length, 3);
});
