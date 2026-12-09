// REL-004a (#25): the consolidated claims register validates and every cited id exists.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateRegister,
  checkCitations,
  runCheck,
  REQUIRED_IDS,
  citedIds,
} from "../../../scripts/check_claims.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const REG = resolve(ROOT, "docs/release/claims-register.json");
const reg = JSON.parse(readFileSync(REG, "utf8"));

test("real register validates and holds every claim id from the REL-004a spec", () => {
  assert.deepEqual(validateRegister(reg), []);
  const ids = new Set(reg.claims.map((c) => c.id));
  for (const id of REQUIRED_IDS) assert.ok(ids.has(id), id);
});

test("real register passes against the issue specs", () => {
  const { errors } = runCheck({
    registerPath: REG,
    specPaths: [resolve(ROOT, "docs/design/release-journey/ISSUES.md")],
  });
  assert.deepEqual(errors, []);
});

test("a grade B row without fallback or blocks fails", () => {
  const bad = structuredClone(reg);
  bad.claims[0].fallback = null;
  bad.claims[1].blocks = [];
  const errors = validateRegister(bad);
  assert.ok(errors.some((e) => e.includes(`${bad.claims[0].id}`) && e.includes("fallback")));
  assert.ok(errors.some((e) => e.includes(`${bad.claims[1].id}`) && e.includes("blocks")));
});

test("a grade A row needs source, quote, date and reader", () => {
  const bad = structuredClone(reg);
  bad.claims[0].new_grade = "A";
  const errors = validateRegister(bad);
  for (const k of ["source_url", "quote_or_field", "read_on", "reader"]) {
    assert.ok(errors.some((e) => e.includes(k)), k);
  }
  bad.claims[0] = { ...bad.claims[0], source_url: "https://x", quote_or_field: "q", read_on: "2026-12-09", reader: "s07" };
  assert.deepEqual(validateRegister(bad), []);
});

test("a spec citing an unregistered claim fails; duplicates and missing required ids fail", () => {
  assert.deepEqual(checkCitations(reg, [{ name: "spec", text: "relies on SUP-1 and PAY-99" }]), ["spec cites unregistered claim PAY-99"]);
  const dup = structuredClone(reg);
  dup.claims.push(dup.claims[0]);
  assert.ok(validateRegister(dup).some((e) => e.includes("duplicate")));
  const missing = structuredClone(reg);
  missing.claims = missing.claims.filter((c) => c.id !== "CF-4");
  assert.ok(validateRegister(missing).includes("required claim CF-4 missing"));
  assert.deepEqual([...citedIds("SUP-01, PRV-8; CF-2")].sort(), ["CF-2", "PRV-8", "SUP-1"]);
});

test("legal and terms rows carry a counsel disposition slot", () => {
  for (const c of reg.claims.filter((c) => c.category === "legal" || c.category === "terms")) {
    assert.ok("counsel_disposition" in c, c.id);
  }
});
