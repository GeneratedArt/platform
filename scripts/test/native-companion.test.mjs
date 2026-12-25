// REL-210 (#92): the native-companion decision record's rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { HEADINGS, RECORD, checkRecord } from "../check_native_companion.mjs";

const md = readFileSync(RECORD, "utf8");
// The record as it was before OWNER signed it: the rules below are about signing.
const blank = md.replace(/^Decision: .*\nDecided by: .*\nDate: .*$/m, "Decision: none recorded\nDecided by:\nDate:")
  .replace("the share is read: 200", "the share is read: ____").replace("above 60 %", "above ____ %").replace("more than 3 times", "more than ____ times");
const signed = (d) => blank.replace("Decision: none recorded\nDecided by:\nDate:", `Decision: ${d}\nDecided by: OWNER\nDate: 2027-01-05`);
const errs = (t) => checkRecord(t).errs.join("; ");

test("the committed record is complete, signed, and has its reopening numbers", () => {
  assert.deepEqual(checkRecord(md), { errs: [], open: [] });
  assert.match(md, /^Decision: stay web\nDecided by: OWNER\nDate: 2026-12-23$/m);
});

test("an unsigned record is allowed, and lists what is open", () => {
  const r = checkRecord(blank);
  assert.deepEqual(r.errs, []);
  assert.deepEqual(r.open, ["no decision recorded (OWNER)", "the reopening numbers are blank (OWNER)"]);
});

test("a missing heading, an ungraded fact and an unknown decision each fail", () => {
  for (const h of HEADINGS) assert.match(errs(md.replace(`\n## ${h}\n`, "\n")), new RegExp(`missing or empty: ${h}`));
  assert.match(errs(md.replace("web or server interface | A |", "web or server interface | |")), /without a grade/);
  assert.match(errs(blank.replace("Decision: none recorded", "Decision: maybe")), /must be one of/);
});

test("a decision needs a name and a date; staying needs the numbers; building needs issues", () => {
  assert.match(errs(blank.replace("Decision: none recorded", "Decision: build iOS")), /Decided by is empty; Date must be/);
  assert.match(errs(blank.replace("Decided by:", "Decided by: someone")), /no decision is recorded/);
  assert.match(errs(signed("stay web")), /reopening numbers/);
  assert.equal(errs(signed("stay web").replaceAll("____", "10")), "");
  assert.match(errs(signed("build iOS")), /follow-up issues/);
  assert.equal(errs(signed("build iOS").replace("None: staying on the web", "#999. None: staying on the web")), "");
});
