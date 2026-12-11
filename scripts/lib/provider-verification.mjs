// REL-213 (#87) configuration guard. Production may set
// CONNECT_GOOGLE_HEALTH_MODE = "open" only when docs/release/provider-verification.json
// records an approval date, an assessment still valid on `today`, the same
// scopes as the adapter descriptor, and the same valid-until date the Worker
// alerts on. Staging may open for listed testers. Pure: inputs are text.
import { createHash } from "node:crypto";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROD_SECTIONS = new Set(["vars", "env.production.vars"]);

/** A real calendar date in YYYY-MM-DD (2027-02-30 and 2027-13-01 are not). */
export const isDate = (s) => { if (typeof s !== "string" || !DATE.test(s)) return false; const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; };

/** {section: {KEY: value}} for simple `KEY = "value"` and `KEY = 'value'` lines. */
export function tomlVars(text) {
  const out = {};
  let sec = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const h = line.match(/^\[([^\[\]]+)\]$/);
    if (h) { sec = h[1].trim(); continue; }
    const kv = line.match(/^([A-Z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)')$/);
    if (kv) (out[sec] ??= {})[kv[1]] = kv[2] ?? kv[3];
  }
  return out;
}

const GUARDED = /CONNECT_GOOGLE_HEALTH_MODE|GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL/;
/**
 * Lines that name a guarded variable but are not a plain `KEY = "value"` assignment under a
 * [section] header (an inline table, a multi-line or unquoted value...). The guard cannot read
 * them, so it fails closed on them instead of letting the Worker read a value CI never saw.
 */
export function unreadableGuardedLines(text) {
  const bad = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!GUARDED.test(line) || line.startsWith("#")) return;
    if (!/^([A-Z0-9_]+)\s*=\s*(?:"[^"]*"|'[^']*')$/.test(line)) bad.push(`wrangler.toml line ${i + 1}`);
  });
  return bad;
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
  for (const at of unreadableGuardedLines(toml)) errs.push(`${at}: CONNECT_GOOGLE_HEALTH_MODE or GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL is set in a form the guard cannot read; use KEY = "value" under a [vars] or [env.<name>.vars] header`);
  for (const [sec, vars] of Object.entries(tomlVars(toml))) {
    const mode = vars.CONNECT_GOOGLE_HEALTH_MODE;
    if (mode === undefined) continue;
    if (!["invite_only", "open"].includes(mode)) { errs.push(`wrangler.toml [${sec}]: CONNECT_GOOGLE_HEALTH_MODE must be invite_only or open`); continue; }
    if (mode !== "open" || !PROD_SECTIONS.has(sec)) continue;
    const at = `wrangler.toml [${sec}] opens Google Health connect`;
    if (!isDate(rec.approved_at)) errs.push(`${at} but provider-verification.json has no approved_at (a real YYYY-MM-DD date)`);
    if (!isDate(rec.assessment_valid_until)) errs.push(`${at} but provider-verification.json has no assessment_valid_until (a real YYYY-MM-DD date)`);
    else if (rec.assessment_valid_until < today) errs.push(`${at} but the assessment ended ${rec.assessment_valid_until}, in the past`);
    if (vars.GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL !== rec.assessment_valid_until) errs.push(`${at} but GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL in the same section does not equal the record's assessment_valid_until`);
  }
  return errs;
}

/**
 * Text of the element carrying data-disclosure="<block>" in an HTML or Liquid page: tags removed,
 * entities for quotes and ampersands decoded, whitespace collapsed. null when the block is absent.
 * Nested elements of the same tag are counted so the whole block is read.
 */
export function disclosureText(html, block) {
  const open = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bdata-disclosure="${block}"[^>]*>`, "i").exec(html ?? "");
  if (!open) return null;
  const tag = open[1].toLowerCase();
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = open.index + open[0].length;
  let depth = 1, m, end = -1;
  while ((m = re.exec(html))) { depth += m[1] ? -1 : 1; if (depth === 0) { end = m.index; break; } }
  if (end < 0) return null;
  return html.slice(open.index + open[0].length, end)
    .replace(/<[^>]+>/g, " ")
    // One pass, so "&amp;quot;" stays the literal text "&quot;" (not decoded twice into a quote).
    .replace(/&(amp|quot|#39|rsquo);/g, (_, e) => (e === "amp" ? "&" : e === "quot" ? '"' : "'"))
    .replace(/\s+/g, " ").trim();
}

export const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

/**
 * The disclosure across modes. Production "open" needs the block on the page, a recorded
 * text_sha256 and approval, and the page text to match the recorded hash. In every mode a
 * recorded hash that no longer matches the page is an error (the text changed after approval).
 * Staging "open" without the block is a note: listed testers only. Returns {errs, notes}.
 */
export function checkDisclosure({ toml, record, page }) {
  const errs = [];
  const notes = [];
  const d = record?.providers?.google_health?.disclosure;
  if (!d || !d.page || !d.block) return { errs: ["provider-verification.json: google_health.disclosure {page, block} is missing"], notes };
  const text = disclosureText(page, d.block);
  const hash = text === null ? null : sha256(text);
  if (d.text_sha256 !== null && !/^[0-9a-f]{64}$/.test(d.text_sha256 ?? "")) errs.push("provider-verification.json: disclosure.text_sha256 must be null or 64 hex characters");
  if (d.text_sha256 && hash && d.text_sha256 !== hash) errs.push(`${d.page}: the ${d.block} disclosure text differs from the approved text (sha256 ${hash.slice(0, 12)}… recorded ${d.text_sha256.slice(0, 12)}…)`);
  if (d.text_sha256 && !hash) errs.push(`${d.page}: the approved ${d.block} disclosure block is missing from the page`);
  for (const [sec, vars] of Object.entries(tomlVars(toml))) {
    if (vars.CONNECT_GOOGLE_HEALTH_MODE !== "open") continue;
    const at = `wrangler.toml [${sec}] opens Google Health connect`;
    if (!PROD_SECTIONS.has(sec)) { if (!hash) notes.push(`${at} for testers; ${d.page} has no ${d.block} disclosure yet`); continue; }
    if (!hash) errs.push(`${at} but ${d.page} has no data-disclosure="${d.block}" block`);
    if (!d.text_sha256) errs.push(`${at} but provider-verification.json records no approved disclosure text (text_sha256)`);
    if (!d.approved_by || !isDate(d.approved_on)) errs.push(`${at} but the disclosure has no approved_by and approved_on`);
  }
  if (!hash) notes.push(`${d.page}: no ${d.block} disclosure block yet (required before production opens)`);
  return { errs, notes };
}
