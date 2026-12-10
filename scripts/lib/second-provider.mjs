// REL-211 (#93): the second-provider decision record.
//
// docs/release/decisions/second-provider.json holds what only people can supply (the
// terms answers, the D3 relaxation, the decision); every provider fact comes from
// docs/release/provider-matrix.json, so the comparison cannot drift from the matrix.
// docs/release/decisions/second-provider.md is generated and checked byte for byte.
import { esc, FIELD_LABELS, FIELDS, providers, renderCell } from "./provider-matrix.mjs";

export const TERMS_IDS = ["paid_print", "printer", "staff_view", "keep_after_revoke"];
export const DECISION_STATUS = ["none_recorded", "chosen", "none_chosen"];
const LIVE = ["invite_only", "verified_live"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Which candidates the evidence allows choosing, and why each other one is not. */
export function eligibility(matrix, rec) {
  const byId = new Map([...providers(matrix)].map((x) => [x.provider.id, x]));
  return rec.candidates.map((id) => {
    const x = byId.get(id);
    if (!x) return { id, eligible: false, reasons: ["not in the matrix"] };
    const p = x.provider;
    const reasons = [];
    const weak = rec.decision_fields.filter((f) => p.fields[f]?.grade !== "A");
    if (weak.length) reasons.push(`not grade A: ${weak.map((f) => FIELD_LABELS[f]).join(", ")}`);
    if (!p.paths_possible_under_d3.some((c) => LIVE.includes(c))) reasons.push("no live path under D3");
    if (x.group.id === "aggregators") reasons.push("aggregator: needs an owner change to D3 first");
    return { id, name: p.name, group: x.group.name, eligible: reasons.length === 0, reasons };
  });
}

export function validateRecord(rec, matrix) {
  const errs = [];
  const e = (s) => errs.push(s);
  if (rec.schema_version !== 1) e("schema_version must be 1");
  const ids = new Set([...providers(matrix)].map((x) => x.provider.id));
  if (!Array.isArray(rec.candidates) || rec.candidates.length < 2) e("candidates must list at least two providers");
  for (const c of rec.candidates ?? []) if (!ids.has(c)) e(`candidate ${c} is not in the matrix`);
  for (const f of rec.decision_fields ?? []) if (!FIELDS.includes(f)) e(`decision field ${f} is not a matrix field`);
  if (!Array.isArray(rec.recheck) || !rec.recheck.every((r) => DATE.test(r.date ?? "") && r.by && r.result)) e("recheck entries need date, by and result");
  const got = (rec.terms_questions ?? []).map((q) => q.id);
  if (JSON.stringify(got) !== JSON.stringify(TERMS_IDS)) e(`terms_questions must be ${TERMS_IDS.join(", ")} in that order`);
  for (const q of rec.terms_questions ?? []) {
    if (!q.question) e(`terms ${q.id}: question text required`);
    if (q.answer !== null && !["yes", "no", "conditional"].includes(q.answer)) e(`terms ${q.id}: answer must be null, yes, no or conditional`);
    // An answer counts only with a named person and written evidence.
    if (q.answer !== null && !(q.answered_in_writing_by && q.evidence)) e(`terms ${q.id}: an answer needs answered_in_writing_by and evidence`);
  }
  const d = rec.decision ?? {};
  if (!DECISION_STATUS.includes(d.status)) e(`decision.status must be one of ${DECISION_STATUS.join(", ")}`);
  if (d.status === "none_recorded" && (d.chosen || d.decided_by || d.decided_on)) e("decision: none_recorded cannot carry chosen, decided_by or decided_on");
  if (d.status !== "none_recorded" && !(d.decided_by && DATE.test(d.decided_on ?? "") && d.rationale)) e("decision: a recorded decision needs decided_by, decided_on and rationale");
  // A recorded decision is pinned to the matrix it was made on; a later matrix edit reopens it.
  if (d.status !== "none_recorded" && d.matrix_version !== matrix.matrix_version) e(`decision: made on matrix ${d.matrix_version}, matrix is now ${matrix.matrix_version}: re-read the rows and re-confirm`);
  if (d.status === "none_recorded" && d.matrix_version) e("decision: none_recorded cannot carry matrix_version");
  if (d.status === "chosen") {
    const el = eligibility(matrix, rec).find((x) => x.id === d.chosen);
    if (!el) e(`decision: chosen ${d.chosen} is not a candidate`);
    else if (!el.eligible) e(`decision: ${d.chosen} cannot be chosen on this evidence (${el.reasons.join("; ")})`);
    for (const q of rec.terms_questions ?? []) if (q.answer === null) e(`decision: terms question ${q.id} unanswered`);
  }
  return errs;
}

/** Items a person still has to supply; empty only when the record is complete. */
export function openItems(rec) {
  const open = [];
  for (const q of rec.terms_questions) if (q.answer === null) open.push(`COUNSEL: terms question ${q.id} has no written answer`);
  if (rec.d3_relaxation.status === "not_requested") open.push("OWNER: D3 relaxation not requested (default no; aggregators and pass-through stay out)");
  if (rec.decision.status === "none_recorded") open.push(`${rec.decision.owners.join(" + ")}: no decision recorded`);
  return open;
}

export function renderRecord(matrix, rec) {
  const refIndex = new Map(matrix.references.map((r, i) => [r.id, i + 1]));
  const byId = new Map([...providers(matrix)].map((x) => [x.provider.id, x.provider]));
  const el = eligibility(matrix, rec);
  const L = [];
  L.push("<!-- Generated by scripts/render_second_provider.mjs from docs/release/decisions/second-provider.json and docs/release/provider-matrix.json. Do not edit by hand; CI fails on a hand edit. -->");
  L.push("");
  L.push("# Second provider or aggregator: decision record");
  L.push("");
  L.push(`Tracking: ${rec.issue}. Facts from matrix version \`${matrix.matrix_version}\`. Every fact below is a matrix cell with its grade; B and C cells start with \`Unconfirmed:\`. Bracketed numbers are the matrix references (docs/release/provider-matrix.md).`);
  L.push("");
  L.push("## Decision");
  L.push("");
  const d = rec.decision;
  if (d.status === "none_recorded") L.push(`**None recorded.** Owners: ${d.owners.join(" + ")}. Until a decision is recorded here, no adapter for another provider is started (onboarding depends on it).`);
  else L.push(`**${d.status === "chosen" ? `Chosen: ${esc(byId.get(d.chosen)?.name ?? d.chosen)}` : "No provider chosen"}** by ${esc(d.decided_by)} on ${d.decided_on}. ${esc(d.rationale)}`);
  L.push("");
  L.push(`D3 relaxation: ${rec.d3_relaxation.status.replace(/_/g, " ")}${rec.d3_relaxation.decided_by ? ` (${esc(rec.d3_relaxation.decided_by)})` : ""}. ${esc(rec.d3_relaxation.note)}`);
  L.push("");
  L.push("## Eligibility on current evidence");
  L.push("");
  L.push(esc(rec.eligibility_rule));
  L.push("");
  L.push("| Candidate | Group | Grades (" + rec.decision_fields.map((f) => FIELD_LABELS[f]).join(", ") + ") | Paths under D3 | Last verified | Can be chosen now |");
  L.push("|---|---|---|---|---|---|");
  for (const x of el) {
    const p = byId.get(x.id);
    L.push(`| ${esc(p.name)} | ${esc(x.group)} | \`${rec.decision_fields.map((f) => p.fields[f].grade).join("")}\` | ${p.paths_possible_under_d3.join(", ") || "none"} | ${p.last_verified} | ${x.eligible ? "yes" : "no: " + esc(x.reasons.join("; "))} |`);
  }
  L.push("");
  L.push(`Eligible now: ${el.filter((x) => x.eligible).map((x) => x.name).join(", ") || "none"}.`);
  L.push("");
  L.push("## Evidence comparison");
  for (const f of rec.decision_fields) {
    L.push("");
    L.push(`### ${FIELD_LABELS[f]}`);
    L.push("");
    L.push("| Candidate | Finding |");
    L.push("|---|---|");
    for (const id of rec.candidates) L.push(`| ${esc(byId.get(id).name)} | ${renderCell(byId.get(id).fields[f], refIndex)} |`);
  }
  L.push("");
  L.push("## Terms questions (OWNER + COUNSEL, in writing)");
  L.push("");
  L.push("| Question | Answer | In writing by | Evidence |");
  L.push("|---|---|---|---|");
  for (const q of rec.terms_questions) L.push(`| ${esc(q.question)} | ${q.answer ?? "unanswered"} | ${q.answered_in_writing_by ? esc(q.answered_in_writing_by) : "none"} | ${q.evidence ? esc(q.evidence) : "none"} |`);
  L.push("");
  L.push("## Re-checks of first-party sources");
  L.push("");
  for (const r of rec.recheck) L.push(`- ${r.date}, ${esc(r.by)}: ${esc(r.result)}${r.hosts_attempted?.length ? ` Hosts: ${r.hosts_attempted.map((h) => "`" + h + "`").join(", ")}.` : ""}`);
  L.push("");
  L.push("## Open items");
  L.push("");
  const open = openItems(rec);
  for (const o of open) L.push(`- ${esc(o)}`);
  if (!open.length) L.push("None.");
  L.push("");
  L.push("Adapter conformance for whichever provider is chosen: docs/contracts/connect-provider-adapter.md.");
  L.push("");
  return L.join("\n");
}
