// REL-210 (#92): the native-companion decision record's rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { HEADINGS, RECORD, checkRecord } from "../check_native_companion.mjs";

const md = readFileSync(RECORD, "utf8");
const signed = (d) => md.replace("Decision: none recorded\nDecided by:\nDate:", `Decision: ${d}\nDecided by: OWNER\nDate: 2027-01-05`);
const errs = (t) => checkRecord(t).errs.join("; ");

test("the committed record is complete and says that nothing is decided", () => {
  const r = checkRecord(md);
  assert.deepEqual(r.errs, []);
  assert.deepEqual(r.open, ["no decision recorded (OWNER)", "the reopening numbers are blank (OWNER)"]);
});

test("a missing heading, an ungraded fact and an unknown decision each fail", () => {
  for (const h of HEADINGS) assert.match(errs(md.replace(`\n## ${h}\n`, "\n")), new RegExp(`missing or empty: ${h}`));
  assert.match(errs(md.replace("web or server interface | A |", "web or server interface | |")), /without a grade/);
  assert.match(errs(md.replace("Decision: none recorded", "Decision: maybe")), /must be one of/);
});

test("a decision needs a name and a date; staying needs the numbers; building needs issues", () => {
  assert.match(errs(md.replace("Decision: none recorded", "Decision: build iOS")), /Decided by is empty; Date must be/);
  assert.match(errs(md.replace("Decided by:", "Decided by: someone")), /no decision is recorded/);
  assert.match(errs(signed("stay web")), /reopening numbers/);
  assert.equal(errs(signed("stay web").replaceAll("____", "10")), "");
  assert.match(errs(signed("build iOS")), /follow-up issues/);
  assert.equal(errs(signed("build iOS").replace("None while no decision", "#999. None while no decision")), "");
});
