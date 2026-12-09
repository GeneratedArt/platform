// Shared logic for the provider capability matrix (REL-201, issue #28).
//
// docs/release/provider-matrix.json is the source; docs/release/provider-matrix.md is
// generated from it by scripts/render_provider_matrix.mjs and checked byte for byte by
// scripts/check_provider_matrix.mjs. No dependency: plain Node, so the check runs in
// any CI job without an install step.

export const REQUIRED_GROUPS = [
  "apple",
  "google-health",
  "android-on-device",
  "oura",
  "whoop",
  "garmin",
  "strava",
  "smaller-vendors",
  "aggregators",
];

export const REQUIRED_PROVIDERS = [
  "apple-health",
  "google-health-api",
  "health-connect",
  "samsung-health",
  "google-fit-rest",
  "oura",
  "whoop",
  "garmin",
  "strava",
  "polar",
  "withings",
  "suunto",
  "coros",
  "junction",
  "terra",
  "other-aggregators",
];

export const FIELDS = [
  "access_model",
  "web_flow",
  "approvals",
  "signals",
  "scopes",
  "limits",
  "history",
  "native_vs_web",
  "raw_data_path",
  "export_fallback",
  "terms",
];

export const FIELD_LABELS = {
  access_model: "Access model",
  web_flow: "Web flow",
  approvals: "Approvals",
  signals: "Signals",
  scopes: "Scopes",
  limits: "Limits",
  history: "History",
  native_vs_web: "Native vs web",
  raw_data_path: "Where raw data travels",
  export_fallback: "Export fallback",
  terms: "Terms risks",
};

export const PATH_CLASSES = ["demo", "import", "invite_only", "verified_live"];

export const D1_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
];
export const LOCATION_SCOPE = "https://www.googleapis.com/auth/googlehealth.location.readonly";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const GRADES = new Set(["A", "B", "C"]);

export function* providers(matrix) {
  for (const g of matrix.groups ?? []) for (const p of g.providers ?? []) yield { group: g, provider: p };
}

/** Structural validation. Returns a list of error strings; empty means valid. */
export function validateMatrix(m) {
  const errs = [];
  const e = (s) => errs.push(s);
  if (m.schema_version !== 1) e("schema_version must be 1");
  if (typeof m.matrix_version !== "string" || !m.matrix_version) e("matrix_version required");
  if (!Number.isInteger(m.stale_after_days) || m.stale_after_days < 1) e("stale_after_days must be a positive integer");
  if (JSON.stringify(m.fields) !== JSON.stringify(FIELDS)) e(`fields must equal ${FIELDS.join(",")}`);
  for (const k of PATH_CLASSES) if (typeof m.path_classes?.[k] !== "string") e(`path_classes.${k} missing`);

  const refs = new Map();
  for (const r of m.references ?? []) {
    if (!r.id || refs.has(r.id)) e(`reference id missing or duplicated: ${r.id}`);
    if (!/^https:\/\//.test(r.url ?? "")) e(`reference ${r.id}: url must be https`);
    if (!DATE.test(r.link_checked_on ?? "")) e(`reference ${r.id}: link_checked_on must be YYYY-MM-DD`);
    if (!["first_party", "third_party", "research_record", "repository"].includes(r.kind)) e(`reference ${r.id}: bad kind`);
    if (typeof r.reachable_from_ci_session !== "boolean") e(`reference ${r.id}: reachable_from_ci_session must be boolean`);
    refs.set(r.id, r);
  }

  const groupIds = (m.groups ?? []).map((g) => g.id);
  for (const g of REQUIRED_GROUPS) if (!groupIds.includes(g)) e(`group missing: ${g}`);
  if (groupIds.length !== REQUIRED_GROUPS.length) e(`expected ${REQUIRED_GROUPS.length} groups, found ${groupIds.length}`);

  const seen = new Set();
  for (const { provider: p } of providers(m)) {
    const at = `provider ${p.id}`;
    if (seen.has(p.id)) e(`${at}: duplicated`);
    seen.add(p.id);
    if (!p.name) e(`${at}: name required`);
    for (const f of FIELDS) {
      const c = p.fields?.[f];
      if (!c) { e(`${at}: field ${f} missing`); continue; }
      if (typeof c.text !== "string" || !c.text.trim()) e(`${at}.${f}: text required`);
      if (!GRADES.has(c.grade)) e(`${at}.${f}: grade must be A, B or C`);
      if (!Array.isArray(c.sources)) e(`${at}.${f}: sources must be an array`);
      else {
        if (c.sources.length === 0 && c.grade !== "C") e(`${at}.${f}: grade ${c.grade} needs at least one source (only C may have none)`);
        for (const s of c.sources) if (!refs.has(s)) e(`${at}.${f}: unknown source ${s}`);
        // An A grade must rest on a source this project read directly.
        if (c.grade === "A" && c.sources.length && !c.sources.some((s) => refs.get(s)?.kind !== "third_party")) {
          e(`${at}.${f}: grade A needs a first-party, repository or research-record source`);
        }
      }
      if (/^(Unconfirmed:|Grade [ABC]\b|recalled, unverified)/i.test(c.text)) e(`${at}.${f}: text must not carry its own grade marker; the renderer adds it`);
    }
    if (typeof p.feasibility !== "string") e(`${at}: feasibility required`);
    if (!Array.isArray(p.open_questions)) e(`${at}: open_questions must be an array`);
    if (!DATE.test(p.last_verified ?? "")) e(`${at}: last_verified must be YYYY-MM-DD`);
    if (typeof p.verified_by !== "string" || !p.verified_by) e(`${at}: verified_by required`);
    if (p.reviewed_by_owner !== null && !(p.reviewed_by_owner && DATE.test(p.reviewed_by_owner.date ?? "") && p.reviewed_by_owner.matrix_version)) {
      e(`${at}: reviewed_by_owner must be null or {date, matrix_version, by}`);
    }
    if (!Array.isArray(p.change_log) || !p.change_log.every((c) => DATE.test(c.date ?? "") && c.change)) e(`${at}: change_log entries need date and change`);
    if (!Array.isArray(p.paths_possible_under_d3) || !p.paths_possible_under_d3.every((x) => PATH_CLASSES.includes(x))) e(`${at}: paths_possible_under_d3 must list path classes`);
  }
  for (const id of REQUIRED_PROVIDERS) if (!seen.has(id)) e(`provider missing: ${id}`);
  return errs;
}

/** Content rules for the D1 (Google) row. */
export function checkGoogleRow(m) {
  const errs = [];
  const g = [...providers(m)].find((x) => x.provider.id === "google-health-api")?.provider;
  if (!g) return ["google-health-api row missing"];
  const d1 = g.d1 ?? {};
  const req = [...(d1.requested_scopes ?? [])].sort();
  if (JSON.stringify(req) !== JSON.stringify([...D1_SCOPES].sort())) errs.push("google: requested_scopes must be exactly the three D1 scopes");
  if (req.includes(LOCATION_SCOPE)) errs.push("google: location scope must not be requested");
  const loc = (d1.not_requested ?? []).find((x) => x.scope === LOCATION_SCOPE);
  if (!loc || !/D14/.test(loc.reason ?? "")) errs.push("google: location scope must be listed as not requested with a reference to D14");
  if (d1.offline_access !== false || d1.refresh_token !== false) errs.push("google: offline_access and refresh_token must be false (D3)");
  const resp = (g.signal_forms ?? []).find((s) => s.signal === "respiration");
  if (!resp || resp.form !== "summary_only" || resp.grade !== "A") errs.push("google: respiration must be summary_only with grade A");
  if (!/summar/i.test(g.fields?.signals?.text ?? "")) errs.push("google: signals cell must say respiration is summary only");
  return errs;
}

const DAY = 86400000;
/**
 * Staleness and review rules against the decision register (REL-004b, #26).
 * `decisions` is docs/release/decisions.json parsed, or null when that file does not exist yet.
 * Expected decision shape: { decisions: [{ id: "D1", status: "signed"|..., provider_id, matrix_version, signed_on }] }
 */
export function checkDecisions(m, decisions, today) {
  const errs = [];
  const notes = [];
  if (!decisions) {
    notes.push("docs/release/decisions.json not present: no signed decision, staleness rule not applied");
    return { errs, notes };
  }
  const byId = new Map([...providers(m)].map((x) => [x.provider.id, x.provider]));
  for (const d of decisions.decisions ?? []) {
    if (!["D1", "D2"].includes(d.id)) continue;
    if (d.status !== "signed") { notes.push(`${d.id} not signed: rule not applied`); continue; }
    const p = byId.get(d.provider_id);
    if (!p) { errs.push(`${d.id}: provider_id ${d.provider_id} is not in the matrix`); continue; }
    if (d.id === "D1") {
      const age = Math.floor((Date.parse(today) - Date.parse(p.last_verified)) / DAY);
      if (age > m.stale_after_days) errs.push(`${d.id}: row ${p.id} last_verified ${p.last_verified} is ${age} days old (limit ${m.stale_after_days})`);
    }
    const r = p.reviewed_by_owner;
    if (!r) { errs.push(`${d.id}: row ${p.id} has no reviewed_by_owner although the decision is signed`); continue; }
    if (d.matrix_version && r.matrix_version !== d.matrix_version) errs.push(`${d.id}: row ${p.id} reviewed at ${r.matrix_version}, decision signed against ${d.matrix_version}`);
    const later = (p.change_log ?? []).filter((c) => c.date > r.date);
    // Every edit after the owner's review must be logged; a last_verified bump without a log entry is an unlogged edit.
    if (p.last_verified > r.date && later.length === 0) errs.push(`${d.id}: row ${p.id} changed after owner review (${r.date}) without a change_log entry`);
  }
  return { errs, notes };
}

/** Markdown table cell escaping: backslashes first, then pipes; newlines collapse to spaces. */
export const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n+/g, " ");

export function renderCell(c, refIndex) {
  const marker = c.grade === "A" ? "" : "Unconfirmed: ";
  const src = c.sources.length ? " " + c.sources.map((s) => `[${refIndex.get(s)}]`).join("") : "";
  return `${marker}${esc(c.text)} (${c.grade})${src}`;
}

export function renderMarkdown(m) {
  const refIndex = new Map(m.references.map((r, i) => [r.id, i + 1]));
  const L = [];
  L.push("<!-- Generated by scripts/render_provider_matrix.mjs from docs/release/provider-matrix.json. Do not edit by hand; CI fails on a hand edit. -->");
  L.push("");
  L.push("# Provider capability matrix");
  L.push("");
  L.push(`Matrix version \`${m.matrix_version}\` · schema ${m.schema_version} · a row is stale ${m.stale_after_days} days after \`last_verified\` once the decision that rests on it is signed. Tracking: REL-201 (#28).`);
  L.push("");
  L.push("Evidence grades: " + Object.entries(m.grades).map(([k, v]) => `**${k}** ${v}`).join(" "));
  L.push("Every B or C cell starts with `Unconfirmed:`. Bracketed numbers point to the references at the end.");
  L.push("");
  L.push("Path classes (kept distinct in the product): " + PATH_CLASSES.map((k) => `\`${k}\` ${m.path_classes[k]}`).join(" "));
  L.push("");
  L.push("## Summary");
  L.push("");
  L.push("| Group | Provider | Paths possible under D3 | Grades (" + FIELDS.map((f) => FIELD_LABELS[f]).join(", ") + ") | Last verified | Owner review |");
  L.push("|---|---|---|---|---|---|");
  for (const { group: g, provider: p } of providers(m)) {
    const grades = FIELDS.map((f) => p.fields[f].grade).join("");
    const rev = p.reviewed_by_owner ? `${p.reviewed_by_owner.date} (${p.reviewed_by_owner.matrix_version})` : "not reviewed";
    L.push(`| ${esc(g.name)} | ${esc(p.name)} | ${p.paths_possible_under_d3.length ? p.paths_possible_under_d3.join(", ") : "none"} | \`${grades}\` | ${p.last_verified} | ${rev} |`);
  }
  for (const g of m.groups) {
    L.push("");
    L.push(`## ${g.name}`);
    for (const p of g.providers) {
      L.push("");
      L.push(`### ${p.name}`);
      L.push("");
      L.push(`Evidence: ${esc(p.evidence_summary)}`);
      L.push("");
      L.push("| Field | Finding |");
      L.push("|---|---|");
      for (const f of FIELDS) L.push(`| ${FIELD_LABELS[f]} | ${renderCell(p.fields[f], refIndex)} |`);
      if (p.d1) {
        L.push(`| D1 scopes requested | ${p.d1.requested_scopes.map((s) => "`" + s + "`").join(", ")} |`);
        L.push(`| D1 scopes not requested | ${p.d1.not_requested.map((s) => "`" + s.scope + "` (" + esc(s.reason) + ")").join(", ")} |`);
        L.push(`| Offline access / refresh token | ${p.d1.offline_access ? "yes" : "no"} / ${p.d1.refresh_token ? "yes" : "no"} (D3) |`);
      }
      for (const s of p.signal_forms ?? []) L.push(`| Signal form: ${s.signal} | ${renderCell({ ...s, text: `${s.form}. ${s.text}` }, refIndex)} |`);
      L.push(`| Feasibility | ${esc(p.feasibility)} |`);
      L.push(`| Open questions | ${p.open_questions.map(esc).join(" ")} |`);
      L.push(`| Last verified | ${p.last_verified} by ${esc(p.verified_by)} |`);
      L.push(`| Owner review | ${p.reviewed_by_owner ? `${p.reviewed_by_owner.date}, ${esc(p.reviewed_by_owner.by ?? "owner")}, version ${p.reviewed_by_owner.matrix_version}` : "not reviewed"} |`);
      L.push(`| Change log | ${p.change_log.map((c) => `${c.date} ${esc(c.by ?? "")}: ${esc(c.change)}`).join("; ")} |`);
    }
  }
  L.push("");
  L.push("## References");
  L.push("");
  L.push("Link checked = the URL was requested from the release-plan session on that date; `unreachable` means the session's network could not reach it, not that the page is missing. A reachable link is not by itself evidence for a cell.");
  L.push("");
  m.references.forEach((r, i) => {
    L.push(`${i + 1}. ${esc(r.title)} (${r.publisher}, ${r.kind.replace("_", "-")}) <${r.url}> · link checked ${r.link_checked_on}: ${r.reachable_from_ci_session ? "reachable" : "unreachable"}${r.note ? " · " + esc(r.note) : ""}`);
  });
  L.push("");
  return L.join("\n");
}
