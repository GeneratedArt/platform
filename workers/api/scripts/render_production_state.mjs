#!/usr/bin/env node
// Renders docs/release/production-state.md from production-state.json so the
// table people read and the data tests check cannot drift (REL-609 #22).
//   node scripts/render_production_state.mjs          # write the .md
//   node scripts/render_production_state.mjs --check  # exit 1 if the .md is stale
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const JSON_PATH = join(root, "docs", "release", "production-state.json");
export const MD_PATH = join(root, "docs", "release", "production-state.md");

// Markdown table cell: escape backslashes first, then pipes; fold newlines.
const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function render(doc) {
  const L = [];
  L.push("# Production state: exists / configured / exercised");
  L.push("");
  L.push(`Generated from \`production-state.json\` by \`workers/api/scripts/render_production_state.mjs\`. Do not edit by hand.`);
  L.push("");
  L.push(`- Observed at: ${doc.generated_at} (repository commit \`${doc.repo_commit}\`)`);
  L.push(`- Observer: ${doc.observer}`);
  L.push(`- Status: ${doc.status}`);
  L.push(`- Raw observations: \`${doc.observations_file}\``);
  L.push(`- Re-run: \`${doc.rerun}\``);
  L.push("");
  L.push("## Headline answers");
  L.push("");
  L.push("| Question | Answer | Blocked reason |");
  L.push("|---|---|---|");
  L.push(`| site_deploy_path | ${doc.site_deploy_path} | ${esc(doc.site_deploy_path_blocked_reason)} |`);
  L.push(`| api_deployed_version | ${doc.api_deployed_version} | ${esc(doc.api_deployed_version_blocked_reason)} |`);
  L.push(`| connect_default_live | ${doc.connect_default_live} | ${esc(doc.connect_default_live_blocked_reason)} |`);
  for (const [id, f] of Object.entries(doc.findings_d)) L.push(`| ${id}: ${esc(f.question)} | ${esc(f.answer)} | ${esc(f.blocked_reason)} (next: ${esc(f.next_owner)}) |`);
  L.push("");
  L.push("## Capabilities");
  L.push("");
  L.push("| Capability | Exists in code | Configured in repo | Configured in account | Exercised | Evidence (UTC) | Issues |");
  L.push("|---|---|---|---|---|---|---|");
  for (const r of doc.capabilities) {
    const ev = r.evidence.map((e) => `${e.source} ${e.at.slice(0, 16)}Z: ${esc(e.result).slice(0, 140)}`).join("<br>");
    L.push(`| ${esc(r.capability)} | ${r.exists_in_code} | ${r.configured_in_repo} | ${r.configured_in_account} | ${r.exercised} | ${ev} | ${(r.issues || []).join(" ")} |`);
  }
  L.push("");
  L.push("UNVERIFIED cells carry `blocked_reason` and `next_owner` in the JSON.");
  L.push("");
  L.push("## Site origins");
  L.push("");
  for (const o of doc.origins) L.push(`- ${o.origin}: preflight ${o.preflight}; in ALLOWED_ORIGINS: ${o.in_allowed_origins}${o.blocked_reason ? ` (${o.blocked_reason})` : ""}`);
  L.push("");
  L.push("## Findings");
  L.push("");
  for (const f of doc.findings) L.push(`- **${f.id}** ${f.text} Owner: ${f.owner}, ${f.issue}.`);
  L.push("");
  L.push("## Migration ledger diff (input to REL-002 #23)");
  L.push("");
  L.push(`Compared against: ${doc.ledger_diff.compared_against}. Observed: ${doc.ledger_diff.observed}.${doc.ledger_diff.blocked_reason ? ` Blocked: ${doc.ledger_diff.blocked_reason}.` : ""}`);
  L.push("");
  L.push("| Migration | Status | Missing | Differing |");
  L.push("|---|---|---|---|");
  for (const r of doc.ledger_diff.rows) L.push(`| ${r.migration} | ${r.status} | ${esc(r.missing.join(", "))} | ${esc(r.differing.join(", "))} |`);
  L.push("");
  return L.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const md = render(JSON.parse(readFileSync(JSON_PATH, "utf8")));
  if (process.argv.includes("--check")) {
    if (!existsSync(MD_PATH) || readFileSync(MD_PATH, "utf8") !== md) {
      console.error("docs/release/production-state.md is stale: run node workers/api/scripts/render_production_state.mjs");
      process.exit(1);
    }
    console.log("production-state.md is current");
  } else {
    writeFileSync(MD_PATH, md);
    console.log(`wrote ${MD_PATH}`);
  }
}
