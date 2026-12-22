// REL-201 (#28) / REL-212 (#31): the facts the provider matrix grades A from
// the Google Health API v4 discovery document, as checks a person can re-run.
// A pass re-confirms those cells against the document; it says nothing about
// approvals, quotas or terms, which come from other pages.
import { D1_SCOPES, LOCATION_SCOPE } from "./provider-matrix.mjs";

export const DISCOVERY_URL = "https://health.googleapis.com/$discovery/rest?version=v4";

function descriptions(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => descriptions(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "description" && typeof v === "string") out.push(v);
      else descriptions(v, out);
    }
  }
  return out;
}

/** Facts the matrix relies on. Each has an id, the matrix field it backs and a test. */
export const FACTS = [
  { id: "d1_scopes_exist", field: "scopes", test: (d) => D1_SCOPES.every((s) => s in (d.auth?.oauth2?.scopes ?? {})) },
  { id: "location_scope_exists", field: "scopes", test: (d) => LOCATION_SCOPE in (d.auth?.oauth2?.scopes ?? {}) },
  { id: "page_size_1440_max_10000", field: "limits", test: (_d, t) => t.some((s) => /\bat most 1440 data points\b/.test(s) && /\bmaximum page size is 10000(?!\d)(?![,.]\d)/.test(s)) },
  { id: "rollup_14_days_heart_rate", field: "history", test: (_d, t) => t.some((s) => /maximum range for [^.]*`heart-rate`[^.]* is 14 days\b/.test(s)) },
  { id: "rollup_90_days_others", field: "history", test: (_d, t) => t.some((s) => /maximum range for all other data types is 90 days\b/.test(s)) },
  { id: "datapoints_methods", field: "web_flow", test: (_d, _t, json) => ["list", "reconcile", "rollUp", "dailyRollUp"].every((m) => json.includes(`"id":"health.users.dataTypes.dataPoints.${m}"`)) },
];

/** Check a parsed discovery document. Returns {revision, results:[{id, field, ok}], ok}. */
export function checkDiscovery(doc) {
  const texts = descriptions(doc);
  const json = JSON.stringify(doc);
  const results = FACTS.map((f) => ({ id: f.id, field: f.field, ok: Boolean(f.test(doc, texts, json)) }));
  return { revision: doc.revision ?? null, results, ok: results.every((r) => r.ok) };
}

/** The revision the matrix cites, read from its reference title. */
export function citedRevision(matrix) {
  const ref = (matrix.references ?? []).find((r) => r.id === "google-health-discovery-v4");
  return ref?.title?.match(/revision (\d{8})/)?.[1] ?? null;
}
