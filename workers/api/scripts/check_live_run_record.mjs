#!/usr/bin/env node
// Lint for the Slice B live-run record (REL-608b #74, gate G9a).
//
// Reads the block between <!-- live-run-record:start --> and <!-- live-run-record:end --> of
// docs/release/slice-b-live-run.md and exits 1 when a field is missing or unfilled, has the
// wrong form, when a step has no pass/fail, or when the record holds anything the issue
// forbids: a measured value, a window date or time, a device model, an email address, a name
// field or a token. Dates and times are allowed only in the three fields that call for them.
//
// Usage: node scripts/check_live_run_record.mjs [path/to/slice-b-live-run.md]
// It reads no health data and contacts nothing.
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIRM = /^(confirmed|not confirmed)$/;
export const FIELDS = {
  "Date of the run": /^\d{4}-\d{2}-\d{2}$/,
  Environment: /^staging$/,
  Commit: /^[0-9a-f]{40}$/,
  "Staff member's role": /^(owner|engineer|designer|operations|other staff)$/,
  "Consent event id": /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  "Signed staff consent reference": /^[A-Z]{2,4}-[A-Za-z0-9-]{1,20}$/,
  "Provider requests": /^\d{1,4}$/,
  "No provider payload sent to our API": CONFIRM,
  "Capture file destroyed": CONFIRM,
  "Piece deleted at": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/,
  "Grant revoked at": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/,
  "Browser storage cleared": CONFIRM,
};
const TIME_FIELDS = new Set(["Date of the run", "Piece deleted at", "Grant revoked at"]);
/** Fields whose value is a long identifier by design; elsewhere a long token-like string is refused. */
const ID_FIELDS = new Set(["Commit", "Consent event id"]);
export const STEPS = 10;

const FORBIDDEN = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, "an email address"],
  [/\b\d{2,3}\s*(bpm|beats|count\/min|\/min)\b/i, "a measured value"],
  [/\b(heart rate|hr|hrv|resting|sleep score|spo2|steps)\s*[:=]?\s*\d/i, "a measured value"],
  [/\b(pixel watch|fitbit\s+(sense|versa|charge|inspire|luxe|ace|ionic)|apple watch|galaxy watch|garmin|oura|whoop|polar)\b/i, "a device model"],
  [/\b(ya29\.|eyJ[A-Za-z0-9_-]{10,}|1\/\/[A-Za-z0-9_-]{10,}|mt\.[A-Za-z0-9_-]+)/, "a token"],
  [/^-\s*(name|staff name|full name|email)\s*:/im, "a name or email field"],
];
const DATE = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/i;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=]{32,}/;

export function checkRecord(text) {
  const errors = [];
  const m = /<!-- live-run-record:start -->([\s\S]*?)<!-- live-run-record:end -->/.exec(text);
  if (!m) return { errors: ["no live-run-record block"], values: {} };
  const block = m[1];
  const values = {};
  for (const line of block.split("\n")) {
    const f = /^-\s*([^:]+):\s*(.*)$/.exec(line.trim());
    if (f) values[f[1].trim()] = f[2].trim();
  }
  for (const [name, re] of Object.entries(FIELDS)) {
    const v = values[name];
    if (v === undefined) errors.push(`${name}: missing`);
    else if (/^<fill/.test(v) || v === "") errors.push(`${name}: not filled`);
    else if (!re.test(v)) errors.push(`${name}: "${v}" does not have the expected form`);
  }
  for (const name of Object.keys(values)) if (!(name in FIELDS)) errors.push(`${name}: not a record field`);
  for (const k of ["No provider payload sent to our API", "Capture file destroyed", "Browser storage cleared"]) {
    if (values[k] === "not confirmed") errors.push(`${k}: not confirmed`);
  }
  const steps = {};
  for (const line of block.split("\n")) {
    const s = /^\|\s*(\d+)\s*\|\s*([^|]*)\|\s*$/.exec(line.trim());
    if (s) steps[Number(s[1])] = s[2].trim();
  }
  for (let i = 1; i <= STEPS; i++) {
    const v = steps[i];
    if (v === undefined) errors.push(`step ${i}: missing`);
    else if (!/^(pass|fail)$/.test(v)) errors.push(`step ${i}: "${v}" is not pass or fail`);
  }
  // Forbidden content, anywhere in the block.
  for (const [re, what] of FORBIDDEN) if (re.test(block)) errors.push(`the record contains ${what}`);
  // Dates and times outside the three time fields; long token-like strings outside the id fields.
  for (const line of block.split("\n")) {
    const f = /^-\s*([^:]+):\s*(.*)$/.exec(line.trim());
    const name = f ? f[1].trim() : null;
    const value = f ? f[2] : line;
    if (/^<fill/.test(value.trim())) continue;
    if (!(name && TIME_FIELDS.has(name)) && DATE.test(value)) errors.push(`${name ?? "a line"}: contains a date or time (only the run date, piece deleted at and grant revoked at may)`);
    if (!(name && ID_FIELDS.has(name)) && LONG_TOKEN.test(value)) errors.push(`${name ?? "a line"}: contains a long token-like string`);
  }
  for (const k of ["Piece deleted at", "Grant revoked at"]) {
    const v = values[k];
    if (v && FIELDS[k].test(v) && FIELDS["Date of the run"].test(values["Date of the run"] ?? "") && v.slice(0, 10) < values["Date of the run"]) errors.push(`${k}: before the run`);
  }
  return { errors: [...new Set(errors)], values };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const path = process.argv[2] ? resolve(process.argv[2]) : resolve(repo, "docs/release/slice-b-live-run.md");
  const { errors } = checkRecord(readFileSync(path, "utf8"));
  if (errors.length) {
    console.error(`live-run record: ${errors.length} problem(s)\n` + errors.map((e) => `  - ${e}`).join("\n"));
    process.exit(1);
  }
  console.log("live-run record: ok");
}
