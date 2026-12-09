// Privacy lint and shape check for the Apple export structure report (REL-209a, #30).
//
// The report must carry structure only. This lint walks every value and fails on anything
// that could be a measured value, a date or time, or a name:
// - numbers are allowed only for schema_version;
// - strings containing a digit 0-8 are refused, except owner_context.ios_version
//   (masks use 9 for every digit; bands are matched against their closed lists);
// - free text is allowed only in owner_context.notes_by_owner, which the owner writes;
// - element, attribute, unit and sleep-value strings must match their name patterns.
import { readFileSync } from "node:fs";

export const COUNT_BANDS = ["0", "1-9", "10-99", "100-999", "1k-9k", "10k-99k", "100k-999k", "1M-9M", "10M+"];
export const SIZE_BANDS = ["0 B", "under 1 MB", "1-10 MB", "10-100 MB", "100 MB-1 GB", "1-2 GB", "2-4 GB", "4-8 GB", "8 GB+"];
export const DENSITY_BANDS = ["under 0.2 per min", "0.2-1 per min", "1-5 per min", "5+ per min"];
export const DURATION_BANDS = ["under 1 min", "1-5 min", "5-15 min", "15-60 min", "over 60 min", "15 min+"];
export const RECORD_KEYS = ["heart_rate", "heart_rate_variability", "sleep_analysis", "respiratory_rate", "step_count", "oxygen_saturation"];

const BAND_SET = new Set([...COUNT_BANDS, ...COUNT_BANDS.map((b) => b + "+"), ...SIZE_BANDS, ...DENSITY_BANDS, ...DURATION_BANDS]);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.:\-]{0,80}$|^\(unusual name\)$/;

/** Returns a list of problems; empty means the report passes. */
export function lintStructureReport(report) {
  const errs = [];
  const walk = (v, path) => {
    if (v === null || typeof v === "boolean") return;
    if (typeof v === "number") {
      if (path !== "schema_version") errs.push(`${path}: numbers are not allowed in the report`);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
      return;
    }
    if (typeof v !== "string") return errs.push(`${path}: unexpected type`);
    if (path === "owner_context.notes_by_owner") return; // owner's own words, reviewed by the owner
    if (path === "owner_context.ios_version") {
      if (!/^\d{1,2}(\.\d{1,2}){0,2}$/.test(v)) errs.push(`${path}: must look like 27.1`);
      return;
    }
    if (BAND_SET.has(v)) return;
    if (path === "tool.version") {
      if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v)) errs.push(`${path}: must be a semver`);
      return;
    }
    if (/time_format_masks\[\d+\]$/.test(path)) {
      if (!/^[9a\-: +T.Z]+$/.test(v)) errs.push(`${path}: a mask may only hold 9, a and separators`);
      return;
    }
    if (/[0-8]/.test(v)) errs.push(`${path}: contains a digit other than the mask digit 9 ("${v.slice(0, 40)}")`);
    if (/\b(19|20)\d\d\b|\d{1,2}:\d{2}/.test(v)) errs.push(`${path}: looks like a date or time`);
    if (/\.(elements\[\d+\]\.name|attributes\[\d+\]|root_attributes\[\d+\]|root_element|hrv_child_elements\[\d+\])$/.test(path) && !NAME_RE.test(v)) errs.push(`${path}: not an XML name`);
    if (/\.units\[\d+\]$/.test(path) && !/^[A-Za-z%/()·°*^\-]{1,24}$|^\(unrecognised unit\)$/.test(v)) errs.push(`${path}: not a unit string`);
    if (/sleep_category_values\[\d+\]$/.test(path) && !/^HKCategoryValueSleepAnalysis[A-Za-z]{1,40}$|^\(unrecognised value\)$/.test(v)) errs.push(`${path}: not a sleep category value`);
    if (/\.pattern$|entry_pattern$/.test(path) && !/^[a-z0-9_.\-/()]+( name\)[a-z0-9.]*)?[a-z0-9_.\-/()]*$/.test(v)) errs.push(`${path}: not a masked entry pattern`);
    if (/\s{2,}|[@<>{}]/.test(v)) errs.push(`${path}: free text is not allowed here`);
  };
  walk(report, "");
  // Shape.
  if (report.schema_version !== 1) errs.push("schema_version must be 1");
  if (!["owner_device", "synthetic"].includes(report.source)) errs.push("source must be owner_device or synthetic");
  if (report.main_xml && report.main_xml.record_types) {
    for (const k of RECORD_KEYS) if (!report.main_xml.record_types[k]) errs.push(`main_xml.record_types.${k} missing`);
    for (const k of Object.keys(report.main_xml.record_types)) if (!RECORD_KEYS.includes(k)) errs.push(`main_xml.record_types.${k} is not on the allow-list`);
  }
  return errs;
}

export function lintFile(path) {
  return lintStructureReport(JSON.parse(readFileSync(path, "utf8")));
}

/** Load InspectorCore from the single-file tool so Node tests exercise the shipped code. */
export function loadInspectorCore(htmlPath) {
  const html = readFileSync(htmlPath, "utf8");
  const m = html.match(/\/\/ ---- core begin[^\n]*\n([\s\S]*?)\/\/ ---- core end/);
  if (!m) throw new Error("core markers not found in " + htmlPath);
  return new Function(`"use strict";\n${m[1]}\nreturn InspectorCore;`)();
}
