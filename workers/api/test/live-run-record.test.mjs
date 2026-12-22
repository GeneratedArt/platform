// REL-608b (#74): the live-run record lint. Synthetic records only; the check reads no health data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { apiDir } from "./helpers/d1.mjs";

const SCRIPT = join(apiDir, "scripts/check_live_run_record.mjs");
const DOC = join(apiDir, "..", "..", "docs/release/slice-b-live-run.md");
const { checkRecord, FIELDS, STEPS } = await import(SCRIPT);

const filled = (over = {}, steps = {}) => {
  const v = {
    "Date of the run": "2027-02-03", Environment: "staging", Commit: "a".repeat(40), "Staff member's role": "engineer",
    "Consent event id": "3b241101-e2bb-4255-8caf-4136c566a962", "Signed staff consent reference": "SC-2027-01",
    "Provider requests": "14", "No provider payload sent to our API": "confirmed", "Capture file destroyed": "confirmed",
    "Piece deleted at": "2027-02-03T10:20Z", "Grant revoked at": "2027-02-03T10:21Z", "Browser storage cleared": "confirmed", ...over,
  };
  const lines = Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => `- ${k}: ${x}`);
  const rows = Array.from({ length: STEPS }, (_, i) => `| ${i + 1} | ${steps[i + 1] ?? "pass"} |`);
  return `# r\n<!-- live-run-record:start -->\n${lines.join("\n")}\n\n| # | Result |\n|---|---|\n${rows.join("\n")}\n<!-- live-run-record:end -->\n`;
};

test("the committed template is not a record yet: every field and step is reported unfilled, exit 1", () => {
  const { errors } = checkRecord(readFileSync(DOC, "utf8"));
  for (const k of Object.keys(FIELDS)) assert.ok(errors.includes(`${k}: not filled`), k);
  for (let i = 1; i <= STEPS; i++) assert.ok(errors.some((e) => e.startsWith(`step ${i}:`)), `step ${i}`);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, DOC], { stdio: "pipe" }), /status 1|Command failed/);
});

test("a complete synthetic record passes", () => {
  assert.deepEqual(checkRecord(filled()).errors, []);
});

test("forms, missing fields, unconfirmed checks and steps", () => {
  const e = (o, s) => checkRecord(filled(o, s)).errors;
  assert.ok(e({ Environment: "production" }).some((x) => x.startsWith("Environment:")));
  assert.ok(e({ Commit: "abc123" }).some((x) => x.startsWith("Commit:")));
  assert.ok(e({ "Staff member's role": "Jane Doe" }).some((x) => x.startsWith("Staff member's role:")));
  assert.ok(e({ "Capture file destroyed": "not confirmed" }).includes("Capture file destroyed: not confirmed"));
  assert.ok(e({ "Grant revoked at": null }).includes("Grant revoked at: missing"));
  assert.ok(e({ "Piece deleted at": "2027-02-01T10:00Z" }).includes("Piece deleted at: before the run"));
  assert.ok(e({}, { 4: "ok" }).some((x) => x.startsWith("step 4:")));
});

test("forbidden content: measured values, window times, device models, emails, names, tokens", () => {
  const extra = (line) => checkRecord(filled().replace("<!-- live-run-record:end -->", `${line}\n<!-- live-run-record:end -->`)).errors;
  assert.ok(extra("Note: resting 58 bpm").includes("the record contains a measured value"));
  assert.ok(extra("Note: heart rate 61").includes("the record contains a measured value"));
  assert.ok(extra("Note: the night of 2027-01-30").some((x) => /date or time/.test(x)));
  assert.ok(extra("Note: window 23:10 to 06:40").some((x) => /date or time/.test(x)));
  assert.ok(extra("Note: 30 January").some((x) => /date or time/.test(x)));
  assert.ok(extra("Note: on a Pixel Watch 2").includes("the record contains a device model"));
  assert.ok(extra("Note: Fitbit Charge 6").includes("the record contains a device model"));
  assert.ok(extra("Note: staff@example.com").includes("the record contains an email address"));
  assert.ok(extra("- Name: someone").includes("the record contains a name or email field"));
  assert.ok(extra("Note: ya29.a0AfH6SMBexample").includes("the record contains a token"));
  assert.ok(extra("Note: " + "Q".repeat(40)).some((x) => /long token-like/.test(x)));
  // Unknown fields are refused too.
  assert.ok(checkRecord(filled({ "Device": "x" })).errors.includes("Device: not a record field"));
});
