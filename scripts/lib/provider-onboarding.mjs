// REL-212 (#31): structure and evidence rules for the provider onboarding record.
// The record is the ```json block in docs/release/provider-onboarding/<provider>.md.
//
// Core rule: a status that claims progress (read, sent, created, set, run, submitted,
// booked, permitted, refused…) must carry its evidence. A claim without evidence fails CI,
// so an approval can never be reported unless it is evidenced.
import { readFileSync } from "node:fs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const QUESTION_IDS = ["i", "ii", "iii", "iv", "v", "vi"];
const QUESTION_STATUS = ["unanswered", "permitted", "permitted_with_condition", "refused"];
export const D1_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
];
const SECRET_LIKE = /GOCSPX-|-----BEGIN|"client_secret"\s*:\s*"[^"]+"|ya29\.|1\/\/0[A-Za-z0-9_-]{20,}/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export function extractRecord(md) {
  const m = md.match(/```json\n([\s\S]*?)\n```/);
  if (!m) throw new Error("no ```json block found");
  return { record: JSON.parse(m[1]), raw: m[1] };
}

const hasEvidence = (ev) => !!ev && DATE.test(ev.date ?? "") && typeof ev.reference === "string" && ev.reference.length > 0;

export function validateRecord(r, raw = JSON.stringify(r)) {
  const errs = [];
  const e = (s) => errs.push(s);
  if (r.schema_version !== 1) e("schema_version must be 1");
  if (!DATE.test(r.as_of ?? "")) e("as_of must be YYYY-MM-DD");
  if (SECRET_LIKE.test(raw)) e("the record appears to contain a secret or token; record names and ids only");
  if (EMAIL.test(raw)) e("the record contains an email address; tester addresses live only in the provider console");

  for (const t of r.terms_log ?? []) {
    if (!/^https:\/\//.test(t.url ?? "")) e(`terms_log ${t.id}: https url required`);
    if (!["not_read", "read"].includes(t.status)) e(`terms_log ${t.id}: status must be not_read or read`);
    if (t.status === "read" && !(DATE.test(t.effective_date ?? "") && DATE.test(t.date_read ?? "") && t.reader && Array.isArray(t.clauses_relied_on))) {
      e(`terms_log ${t.id}: a read document needs effective_date, date_read, reader and clauses_relied_on`);
    }
  }
  const ids = (r.questions ?? []).map((q) => q.id);
  if (JSON.stringify(ids) !== JSON.stringify(QUESTION_IDS)) e("questions must be i..vi in order");
  for (const q of r.questions ?? []) {
    if (!QUESTION_STATUS.includes(q.status)) e(`question ${q.id}: bad status ${q.status}`);
    if (q.status !== "unanswered" && !(q.clause && q.our_reading)) e(`question ${q.id}: an answer needs a quoted clause (or "no clause found") and our reading`);
    if (q.status !== "unanswered" && !(r.written_request?.reply_date && DATE.test(r.written_request.reply_date))) e(`question ${q.id}: an answer needs the provider's reply date in written_request`);
  }
  const w = r.written_request ?? {};
  if (!["not_sent", "sent", "replied"].includes(w.status)) e("written_request.status must be not_sent, sent or replied");
  if (w.status !== "not_sent" && !(w.channel && DATE.test(w.date ?? "") && w.reference)) e("written_request: sent needs channel, date and reference");
  if (w.status === "replied" && !(w.reply_summary && DATE.test(w.reply_date ?? ""))) e("written_request: replied needs reply_summary and reply_date");

  // Fallback branch: (i) or (ii) refused => D1 superseded and Slice B blocked.
  const refused = (r.questions ?? []).filter((q) => ["i", "ii"].includes(q.id) && q.status === "refused");
  if (refused.length && !(r.fallback?.fired && r.fallback?.d1_superseded_by && r.fallback?.slice_b_blocked)) {
    e(`fallback: question ${refused.map((q) => q.id).join(" and ")} refused, so fallback.fired, d1_superseded_by and slice_b_blocked must be set`);
  }
  if (r.delete_on_revoke !== null && typeof r.delete_on_revoke !== "boolean") e("delete_on_revoke must be null or boolean");
  if (typeof r.delete_on_revoke === "boolean" && (r.questions ?? []).find((q) => q.id === "iv")?.status === "unanswered") e("delete_on_revoke set while question iv is unanswered");

  for (const p of r.projects ?? []) {
    if (!["staging", "production"].includes(p.environment)) e(`project: bad environment ${p.environment}`);
    if (p.status !== "not_created") {
      if (!hasEvidence(p.evidence) || !p.project_id || !p.client_id) e(`project ${p.environment}: created needs project_id, client_id and evidence {date, reference}`);
      if (p.consent_screen_status && !["testing", "in_production"].includes(p.consent_screen_status)) e(`project ${p.environment}: consent_screen_status must be testing or in_production`);
      if (p.consent_screen_status === "in_production" && r.verification?.status !== "approved") e(`project ${p.environment}: in_production needs verification approved`);
      if (JSON.stringify([...(p.scopes ?? [])].sort()) !== JSON.stringify([...D1_SCOPES].sort())) e(`project ${p.environment}: scopes must be exactly the three D1 scopes`);
      if (p.client_type !== "web") e(`project ${p.environment}: client_type must be web`);
    }
  }
  const s = r.worker_secrets ?? {};
  if (JSON.stringify(s.names) !== JSON.stringify(["GOOGLE_HEALTH_CLIENT_ID", "GOOGLE_HEALTH_CLIENT_SECRET"])) e("worker_secrets.names must be the two fixed names");
  if ((s.staging_set || s.production_set) && !hasEvidence(s.evidence)) e("worker_secrets: set needs evidence {date, reference}");

  for (const [k, c] of Object.entries(r.consent_checks ?? {})) {
    if (c.status !== "not_run" && !(DATE.test(c.date ?? "") && hasEvidence(c.evidence))) e(`consent_checks.${k}: run needs date and evidence`);
    if (k === "listed_account" && c.status !== "not_run" && (c.location_scope_in_token !== false || c.refresh_token_returned !== false)) {
      e("consent_checks.listed_account: a passing run shows no location scope and no refresh token");
    }
  }
  const v = r.verification ?? {};
  if (!["not_submitted", "submitted", "approved", "rejected"].includes(v.status)) e("verification.status invalid");
  if (v.status !== "not_submitted" && !(DATE.test(v.submitted_on ?? "") && v.case_reference)) e("verification: submitted needs submitted_on and case_reference");
  if (v.status === "not_submitted" && !(v.blocked_by ?? []).length) e("verification: while not submitted, name the blocking issues");
  const a = r.security_assessment ?? {};
  if (!["not_started", "quoted", "booked", "passed", "failed"].includes(a.status)) e("security_assessment.status invalid");
  if (a.status !== "not_started" && !(a.assessor && hasEvidence(a.evidence))) e("security_assessment: progress needs assessor and evidence");

  // Approvals: each must be evidenced, and the path classes must agree with them.
  for (const ap of r.evidenced_approvals ?? []) if (!(ap.what && hasEvidence(ap.evidence))) e(`evidenced_approvals: "${ap.what}" lacks evidence {date, reference}`);
  if (v.status === "approved" && !(r.evidenced_approvals ?? []).some((ap) => /verification/i.test(ap.what ?? "") && hasEvidence(ap.evidence))) e("verification approved needs an evidenced_approvals entry");
  const pc = r.path_classes ?? {};
  const created = (r.projects ?? []).some((p) => p.status !== "not_created");
  if (pc.invite_only?.available && !(created && s.staging_set)) e("path_classes.invite_only cannot be available without a created project and staging secrets");
  if (pc.verified_live?.available && !(v.status === "approved" && ["booked", "passed"].includes(a.status) && (r.evidenced_approvals ?? []).length)) {
    e("path_classes.verified_live cannot be available without evidenced verification approval");
  }
  for (const k of ["invite_only", "verified_live"]) if (!pc[k]?.available && !pc[k]?.blocked_by) e(`path_classes.${k}: say what blocks it`);
  return errs;
}

/** Acceptance items still open; informational, does not fail CI. */
export function openItems(r) {
  const o = [];
  for (const t of r.terms_log) if (t.status !== "read") o.push(`terms not read: ${t.id}`);
  if (r.written_request.status === "not_sent") o.push("written request (i)-(iv) not sent");
  for (const q of r.questions) if (q.status === "unanswered") o.push(`question ${q.id} unanswered`);
  for (const p of r.projects) if (p.status === "not_created") o.push(`${p.environment} project not created`);
  if (!r.worker_secrets.staging_set) o.push("staging Worker secrets not set");
  if (r.test_users.runbook_dry_run === null) o.push("test-user runbook not exercised");
  for (const [k, c] of Object.entries(r.consent_checks)) if (c.status === "not_run") o.push(`consent check not run: ${k}`);
  if (r.verification.status === "not_submitted") o.push("verification not submitted");
  if (r.security_assessment.status === "not_started") o.push("security assessment not started");
  return o;
}

export function loadRecord(path) {
  return extractRecord(readFileSync(path, "utf8"));
}
