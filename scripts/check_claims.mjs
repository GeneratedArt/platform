#!/usr/bin/env node
// REL-004a (#25): checks docs/release/claims-register.json.
//
//  1. Every row matches the schema rules in docs/release/schemas/claims-register.schema.json
//     (hand-checked here so the check needs no dependency).
//  2. Every claim id named in the REL-004a spec exists.
//  3. Every claim id cited in an issue spec (docs/design/release-journey/ISSUES.md and any
//     extra files given with --spec) exists in the register.
//  4. Every row still at grade B or C names a fallback and at least one issue it blocks;
//     a row at grade A names its source, the quoted passage or field, the date and the reader.
//
// Usage: node scripts/check_claims.mjs [--register path] [--spec path ...]
// Run by the REL-003 (#24) site job and by workers/api/test/claims.register.test.mjs.

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const REQUIRED_IDS = [
  ...range("SUP", 10), ...range("PAY", 10), ...range("PRV", 8), ...range("CF", 4),
];
const ID_RE = /\b(SUP|PAY|PRV|CF|LEG)-(\d{1,3})\b/g;
const GRADES = new Set(["A", "B", "C"]);
const CATEGORIES = new Set(["supplier", "payment", "provider", "platform", "legal", "terms"]);
const DISPOSITIONS = new Set([null, "confirmed", "corrected", "not_applicable"]);

function range(prefix, n) {
  return Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`);
}

const isIssueList = (v) => Array.isArray(v) && v.every((x) => Number.isInteger(x) && x > 0);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

export function validateRegister(reg) {
  const errors = [];
  if (!reg || typeof reg !== "object") return ["register is not an object"];
  if (reg.version !== 1) errors.push("version must be 1");
  if (!nonEmpty(reg.owner)) errors.push("owner missing");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reg.updated_on ?? "")) errors.push("updated_on must be YYYY-MM-DD");
  if (!Array.isArray(reg.claims)) return [...errors, "claims must be an array"];
  const seen = new Set();
  for (const [i, c] of reg.claims.entries()) {
    const at = `claims[${i}]${c?.id ? ` (${c.id})` : ""}`;
    if (!/^(SUP|PAY|PRV|CF|LEG)-\d+$/.test(c?.id ?? "")) { errors.push(`${at}: bad id`); continue; }
    if (seen.has(c.id)) errors.push(`${at}: duplicate id`);
    seen.add(c.id);
    if (!CATEGORIES.has(c.category)) errors.push(`${at}: bad category`);
    if (!nonEmpty(c.statement) || c.statement.length < 10) errors.push(`${at}: statement missing`);
    if (!isIssueList(c.used_by) || c.used_by.length === 0) errors.push(`${at}: used_by must list issue numbers`);
    if (!GRADES.has(c.prior_grade)) errors.push(`${at}: bad prior_grade`);
    if (!GRADES.has(c.new_grade)) errors.push(`${at}: bad new_grade`);
    if (!isIssueList(c.blocks)) errors.push(`${at}: blocks must be issue numbers`);
    if (!isIssueList(c.settled_by)) errors.push(`${at}: settled_by must be issue numbers`);
    for (const k of ["source_url", "quote_or_field", "read_on", "reader", "fallback"]) {
      if (!(k in c)) errors.push(`${at}: ${k} missing (use null)`);
    }
    if ("counsel_disposition" in c && !DISPOSITIONS.has(c.counsel_disposition)) {
      errors.push(`${at}: bad counsel_disposition`);
    }
    if (c.new_grade === "A") {
      for (const k of ["source_url", "quote_or_field", "read_on", "reader"]) {
        if (!nonEmpty(c[k])) errors.push(`${at}: grade A needs ${k}`);
      }
      if (c.read_on && !/^\d{4}-\d{2}-\d{2}$/.test(c.read_on)) errors.push(`${at}: read_on must be YYYY-MM-DD`);
    } else {
      if (!nonEmpty(c.fallback) || c.fallback.length < 10) errors.push(`${at}: grade ${c.new_grade} needs a fallback`);
      if (!Array.isArray(c.blocks) || c.blocks.length === 0) errors.push(`${at}: grade ${c.new_grade} needs the issue(s) it blocks`);
    }
  }
  for (const id of REQUIRED_IDS) if (!seen.has(id)) errors.push(`required claim ${id} missing`);
  return errors;
}

export function citedIds(text) {
  const out = new Set();
  for (const m of text.matchAll(ID_RE)) out.add(`${m[1]}-${Number(m[2])}`);
  return out;
}

export function checkCitations(reg, specs) {
  const known = new Set((reg.claims ?? []).map((c) => c.id));
  const errors = [];
  for (const { name, text } of specs) {
    for (const id of citedIds(text)) if (!known.has(id)) errors.push(`${name} cites unregistered claim ${id}`);
  }
  return errors;
}

export function runCheck({ registerPath, specPaths }) {
  const reg = JSON.parse(readFileSync(registerPath, "utf8"));
  const specs = specPaths.map((p) => ({ name: p, text: readFileSync(p, "utf8") }));
  const errors = [...validateRegister(reg), ...checkCitations(reg, specs)];
  const open = reg.claims.filter((c) => c.new_grade !== "A").length;
  return { errors, total: reg.claims.length, open };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let registerPath = resolve(ROOT, "docs/release/claims-register.json");
  const specPaths = [resolve(ROOT, "docs/design/release-journey/ISSUES.md")];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--register") registerPath = resolve(args[++i]);
    else if (args[i] === "--spec") specPaths.push(resolve(args[++i]));
  }
  const { errors, total, open } = runCheck({ registerPath, specPaths });
  for (const e of errors) console.error(`check_claims: ${e}`);
  console.log(`check_claims: ${total} claims, ${open} still at grade B or C, ${errors.length} error(s)`);
  process.exit(errors.length ? 1 : 0);
}
