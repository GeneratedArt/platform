// REL-211 (#93): the decision record's rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eligibility, openItems, renderRecord, validateRecord } from "../lib/second-provider.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const matrix = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const record = JSON.parse(readFileSync(resolve(root, "docs/release/decisions/second-provider.json"), "utf8"));
const clone = (x) => structuredClone(x);

test("the committed record is valid, matches its generated Markdown and records no decision", () => {
  assert.deepEqual(validateRecord(record, matrix), []);
  assert.equal(readFileSync(resolve(root, "docs/release/decisions/second-provider.md"), "utf8"), renderRecord(matrix, record));
  assert.equal(record.decision.status, "none_recorded");
  assert.ok(openItems(record).some((o) => /no decision recorded/.test(o)));
});

test("no candidate is eligible on grade B or C evidence, and aggregators need a D3 change", () => {
  const el = eligibility(matrix, record);
  assert.deepEqual(el.filter((x) => x.eligible), []);
  for (const x of el.filter((x) => x.id === "junction" || x.id === "terra")) assert.ok(x.reasons.some((r) => /D3/.test(r)));
});

test("choosing a provider on current evidence fails, and so does choosing without written terms answers", () => {
  const r = clone(record);
  r.decision = { ...r.decision, status: "chosen", chosen: "oura", decided_by: "someone", decided_on: "2026-12-10", rationale: "x" };
  const errs = validateRecord(r, matrix);
  assert.ok(errs.some((e) => /oura cannot be chosen/.test(e)));
  assert.ok(errs.some((e) => /paid_print unanswered/.test(e)));

  // Even with every decision field graded A and a live path, unanswered terms still block.
  const m = clone(matrix);
  const oura = m.groups.find((g) => g.id === "oura").providers[0];
  for (const f of r.decision_fields) oura.fields[f] = { ...oura.fields[f], grade: "A", sources: ["oura-api-v2"] };
  oura.paths_possible_under_d3 = ["import", "invite_only"];
  const e2 = validateRecord(r, m);
  assert.ok(!e2.some((e) => /cannot be chosen/.test(e)));
  assert.equal(e2.filter((e) => /unanswered/.test(e)).length, 4);
});

test("an answer without a named person and written evidence is refused; a decision made on an older matrix is reopened", () => {
  const r = clone(record);
  r.terms_questions[0].answer = "yes";
  assert.ok(validateRecord(r, matrix).some((e) => /answered_in_writing_by and evidence/.test(e)));
  const r2 = clone(record);
  r2.decision = { ...r2.decision, status: "none_chosen", decided_by: "someone", decided_on: "2026-12-10", rationale: "x", matrix_version: "2026-01-01.1" };
  assert.ok(validateRecord(r2, matrix).some((e) => /re-read the rows/.test(e)));
  r2.decision.matrix_version = matrix.matrix_version;
  assert.deepEqual(validateRecord(r2, matrix), []);
  const r3 = clone(record);
  r3.decision.decided_by = "someone";
  assert.ok(validateRecord(r3, matrix).some((e) => /none_recorded cannot carry/.test(e)));
});
