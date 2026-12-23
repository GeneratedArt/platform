#!/usr/bin/env node
// CI check for the native-companion decision record (REL-210, #92). It holds the headings the issue
// asks for, a grade on every fact, and a decision that is either absent or signed and dated.
// Run by scripts/test/native-companion.test.mjs; by hand: node scripts/check_native_companion.mjs
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HEADINGS = ["Options", "Evidence and grades", "Data path", "Cost and lead time", "Review risk", "Decision", "Kill criteria", "Follow-up issues"];
export const DECISIONS = ["none recorded", "stay web", "build iOS", "build Android", "build both"];
export const RECORD = resolve(dirname(fileURLToPath(import.meta.url)), "../docs/release/decisions/native-companion.md");

export function checkRecord(md) {
  const errs = [], open = [];
  const section = (h) => md.split(`\n## ${h}\n`)[1]?.split("\n## ")[0];
  for (const h of HEADINGS) if (!section(h)?.trim()) errs.push(`heading missing or empty: ${h}`);
  const field = (k) => new RegExp(`^${k}:[ \\t]*(.*)$`, "m").exec(md)?.[1].trim();
  const decision = field("Decision"), by = field("Decided by"), on = field("Date");
  if (!DECISIONS.includes(decision)) errs.push(`Decision must be one of: ${DECISIONS.join(", ")}`);
  const rows = (section("Evidence and grades") ?? "").split("\n").filter((l) => l.startsWith("|")).slice(2);
  if (!rows.length) errs.push("no facts under Evidence and grades");
  for (const r of rows) if (!/^(A|B|C|none)$/.test(r.split("|")[2]?.trim())) errs.push(`fact without a grade: ${r.slice(0, 80)}`);
  const blanks = (section("Kill criteria") ?? "").includes("____");
  if (decision === "none recorded") {
    if (by || on) errs.push("a name or date is filled in but no decision is recorded");
    open.push("no decision recorded (OWNER)");
    if (blanks) open.push("the reopening numbers are blank (OWNER)");
  } else {
    if (!by) errs.push("Decided by is empty");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on ?? "")) errs.push("Date must be YYYY-MM-DD");
    if (decision === "stay web" && blanks) errs.push("stay web needs the reopening numbers");
    if (decision?.startsWith("build") && !/#\d+/.test(section("Follow-up issues") ?? "")) errs.push("a decision to build needs its follow-up issues");
  }
  return { errs, open };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { errs, open } = checkRecord(readFileSync(RECORD, "utf8"));
  for (const o of open) console.log(`open: ${o}`);
  for (const e of errs) console.error(`::error file=docs/release/decisions/native-companion.md::${e}`);
  if (errs.length) process.exit(1);
  console.log("native-companion record ok");
}
