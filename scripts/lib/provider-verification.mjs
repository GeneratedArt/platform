// REL-213 (#87) configuration guard. Production may set
// CONNECT_GOOGLE_HEALTH_MODE = "open" only when docs/release/provider-verification.json
// records an approval date, an assessment still valid on `today`, the same
// scopes as the adapter descriptor, and the same valid-until date the Worker
// alerts on. Staging may open for listed testers. Pure: inputs are text.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROD_SECTIONS = new Set(["vars", "env.production.vars"]);

/** {section: {KEY: value}} for simple `KEY = "value"` lines. */
export function tomlVars(text) {
  const out = {};
  let sec = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const h = line.match(/^\[([^\[\]]+)\]$/);
    if (h) { sec = h[1].trim(); continue; }
    const kv = line.match(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"$/);
    if (kv) (out[sec] ??= {})[kv[1]] = kv[2];
  }
  return out;
}

/** Scope URLs from the GOOGLE_SCOPES map in src/connect/providers/googleHealth.ts. */
export function descriptorScopes(src) {
  const block = src.match(/GOOGLE_SCOPES[^{]*\{([\s\S]*?)\}/)?.[1] ?? "";
  return [...block.matchAll(/"(https:\/\/www\.googleapis\.com\/auth\/[^"]+)"/g)].map((m) => m[1]);
}

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function checkVerification({ toml, record, descriptor, today }) {
  const errs = [];
  const rec = record?.providers?.google_health;
  if (!rec) return ["provider-verification.json: providers.google_health is missing"];
  const want = descriptorScopes(descriptor);
  if (want.length === 0) errs.push("googleHealth.ts: GOOGLE_SCOPES not found");
  else if (!same(rec.scopes ?? [], want)) errs.push("provider-verification.json: scopes differ from the adapter descriptor (googleHealth.ts GOOGLE_SCOPES)");
  for (const [sec, vars] of Object.entries(tomlVars(toml))) {
    const mode = vars.CONNECT_GOOGLE_HEALTH_MODE;
    if (mode === undefined) continue;
    if (!["invite_only", "open"].includes(mode)) { errs.push(`wrangler.toml [${sec}]: CONNECT_GOOGLE_HEALTH_MODE must be invite_only or open`); continue; }
    if (mode !== "open" || !PROD_SECTIONS.has(sec)) continue;
    const at = `wrangler.toml [${sec}] opens Google Health connect`;
    if (!DATE.test(rec.approved_at ?? "")) errs.push(`${at} but provider-verification.json has no approved_at`);
    if (!DATE.test(rec.assessment_valid_until ?? "")) errs.push(`${at} but provider-verification.json has no assessment_valid_until`);
    else if (rec.assessment_valid_until < today) errs.push(`${at} but the assessment ended ${rec.assessment_valid_until}, in the past`);
    if (vars.GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL !== rec.assessment_valid_until) errs.push(`${at} but GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL in the same section does not equal the record's assessment_valid_until`);
  }
  return errs;
}
