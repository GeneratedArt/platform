// REL-201 (#28) acceptance tests. Run: node --test scripts/test/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  D1_SCOPES, FIELDS, LOCATION_SCOPE, REQUIRED_GROUPS, REQUIRED_PROVIDERS,
  checkDecisions, checkGoogleRow, providers, renderMarkdown, validateMatrix,
} from "../lib/provider-matrix.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = () => JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
const row = (m, id) => [...providers(m)].find((x) => x.provider.id === id).provider;

test("schema: the matrix validates, nine groups, every provider and field graded", () => {
  const m = load();
  assert.deepEqual(validateMatrix(m), []);
  assert.deepEqual(m.groups.map((g) => g.id), REQUIRED_GROUPS);
  const ids = [...providers(m)].map((x) => x.provider.id);
  for (const id of REQUIRED_PROVIDERS) assert.ok(ids.includes(id), id);
  for (const { provider: p } of providers(m))
    for (const f of FIELDS) {
      assert.match(p.fields[f].grade, /^[ABC]$/);
      assert.ok(p.fields[f].sources.length > 0 || p.fields[f].grade === "C", `${p.id}.${f}`);
    }
});

test("schema: the JSON schema file lists the same fields as the checker", () => {
  const s = JSON.parse(readFileSync(resolve(root, "docs/release/schemas/provider-matrix.schema.json"), "utf8"));
  assert.deepEqual(s.properties.fields.const, FIELDS);
  assert.deepEqual(s.$defs.provider.properties.fields.required, FIELDS);
});

test("schema: a graded B cell without a source fails; an unknown source fails", () => {
  const m = load();
  row(m, "oura").fields.signals.sources = [];
  row(m, "polar").fields.limits.sources = ["no-such-ref"];
  const errs = validateMatrix(m).join("\n");
  assert.match(errs, /oura\.signals: grade B needs at least one source/);
  assert.match(errs, /polar\.limits: unknown source/);
});

test("generation: the committed table is byte-identical to the generator output", () => {
  const md = readFileSync(resolve(root, "docs/release/provider-matrix.md"), "utf8");
  assert.equal(md, renderMarkdown(load()));
  const tampered = md.replace("| Oura | Oura |", "| Oura | Oura (edited) |");
  assert.notEqual(tampered, renderMarkdown(load()));
});

test("wording: every B or C cell starts with Unconfirmed: and shows its grade; A cells do not", () => {
  const m = load();
  const md = renderMarkdown(m);
  let checked = 0;
  for (const { provider: p } of providers(m))
    for (const f of FIELDS) {
      const c = p.fields[f];
      const line = md.split("\n").find((l) => l.includes(c.text.replace(/\|/g, "\\|").slice(0, 60)));
      assert.ok(line, `${p.id}.${f} rendered`);
      const cellText = line.split(" | ")[1];
      if (c.grade === "A") assert.ok(!cellText.startsWith("Unconfirmed:"), `${p.id}.${f}`);
      else assert.ok(cellText.startsWith("Unconfirmed:"), `${p.id}.${f}`);
      assert.ok(cellText.includes(`(${c.grade})`), `${p.id}.${f} shows grade`);
      checked++;
    }
  assert.ok(checked >= 16 * FIELDS.length);
});

test("content: Google row requests exactly the three D1 scopes, not location (D14), respiration summary-only A", () => {
  const m = load();
  assert.deepEqual(checkGoogleRow(m), []);
  const g = row(m, "google-health-api");
  assert.deepEqual([...g.d1.requested_scopes].sort(), [...D1_SCOPES].sort());
  assert.ok(g.d1.not_requested.some((x) => x.scope === LOCATION_SCOPE && /D14/.test(x.reason)));
  const bad = load();
  row(bad, "google-health-api").d1.requested_scopes.push(LOCATION_SCOPE);
  row(bad, "google-health-api").signal_forms.find((s) => s.signal === "respiration").grade = "B";
  const errs = checkGoogleRow(bad).join("\n");
  assert.match(errs, /exactly the three D1 scopes/);
  assert.match(errs, /respiration must be summary_only with grade A/);
});

const signedD1 = (version) => ({ decisions: [{ id: "D1", status: "signed", provider_id: "google-health-api", matrix_version: version, signed_on: "2026-12-10" }] });

test("staleness: fixed clock, D1 row older than 60 days fails, within 60 days passes", () => {
  const m = load();
  const g = row(m, "google-health-api");
  g.last_verified = "2026-12-09";
  g.reviewed_by_owner = { date: "2026-12-10", by: "owner", matrix_version: m.matrix_version };
  assert.deepEqual(checkDecisions(m, signedD1(m.matrix_version), "2027-02-07").errs, []); // 60 days
  assert.match(checkDecisions(m, signedD1(m.matrix_version), "2027-02-08").errs.join(), /61 days old/);
});

test("staleness: no decisions file or an unsigned D1 applies no rule", () => {
  const m = load();
  row(m, "google-health-api").last_verified = "2020-01-01";
  assert.deepEqual(checkDecisions(m, null, "2027-06-01").errs, []);
  assert.deepEqual(checkDecisions(m, { decisions: [{ id: "D1", status: "proposed", provider_id: "google-health-api" }] }, "2027-06-01").errs, []);
});

test("review: a signed D1/D2 needs reviewed_by_owner at the signed version, and later edits must be logged", () => {
  const m = load();
  const dec = { decisions: [signedD1(m.matrix_version).decisions[0], { id: "D2", status: "signed", provider_id: "apple-health", matrix_version: m.matrix_version }] };
  let errs = checkDecisions(m, dec, "2026-12-11").errs.join("\n");
  assert.match(errs, /D1: row google-health-api has no reviewed_by_owner/);
  assert.match(errs, /D2: row apple-health has no reviewed_by_owner/);
  for (const id of ["google-health-api", "apple-health"]) row(m, id).reviewed_by_owner = { date: "2026-12-10", by: "owner", matrix_version: m.matrix_version };
  assert.deepEqual(checkDecisions(m, dec, "2026-12-11").errs, []);
  const g = row(m, "google-health-api");
  g.last_verified = "2026-12-20";
  g.change_log = g.change_log.filter((c) => c.date <= "2026-12-10");
  assert.match(checkDecisions(m, dec, "2026-12-21").errs.join(), /changed after owner review/);
  g.change_log.push({ date: "2026-12-20", by: "S07", change: "approvals re-graded" });
  assert.deepEqual(checkDecisions(m, dec, "2026-12-21").errs, []);
  g.reviewed_by_owner.matrix_version = "old";
  assert.match(checkDecisions(m, dec, "2026-12-21").errs.join(), /reviewed at old/);
});
