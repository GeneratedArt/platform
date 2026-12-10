#!/usr/bin/env node
// REL-005 (#29): job-summary tables for render-compare.yml.
//   node rel005-summary.mjs <compare|ops|styles> <json-file>
// Reads what a test wrote and prints a markdown table (stdout and $GITHUB_STEP_SUMMARY).
// It never throws over the test's own result: a missing file exits 3 and invalid JSON exits
// 4, each with its own ::error:: line, so the caller can report both statuses separately.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const [kind, file] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const T = JSON.parse(readFileSync(join(here, "../../workers/api/client/engine/thresholds.json"), "utf8"));
const out = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + "\n"); };

if (!file || !existsSync(file)) { console.log(`::error::${kind}: ${file || "(no path)"} is missing. The test did not write its metrics (crash or early exit); its own status is reported separately.`); process.exit(3); }
let data;
try { data = JSON.parse(readFileSync(file, "utf8")); } catch (e) { console.log(`::error::${kind}: ${file} is not valid JSON (${String(e.message).split("\n")[0]}). It may be partial.`); process.exit(4); }

const r = (m, k) => (m && m[k] !== undefined ? +Number(m[k]).toFixed(6) : "-");
const metric = (m) => (m ? `${r(m, "diff_ratio")} / ${r(m, "max_diff")} / ${r(m, "mean_diff")}` : "-");

try {
if (kind === "compare") {
  const rows = Array.isArray(data) ? data : [];
  out(`\n### Comparison against the Chromium master (${rows.length} browser × style rows)`);
  out(`**CI gate:** at ${T.compare_w}×${T.compare_h} (box-downscaled), channel tolerance ${T.channel}: same recipe diff_ratio ≤ same_max ${T.same_max}; synthetic-01 vs -02 diff_ratio ≥ different_min ${T.different_min}. The 900×1200 columns are recorded, not gated.\n`);
  out(`| browser | style | **gate: same recipe vs master ${T.compare_w}×${T.compare_h}** ratio / max / mean | **gate: 01 vs 02 ${T.compare_w}×${T.compare_h}** ratio / max / mean | same ≤ ${T.same_max} | 01/02 ≥ ${T.different_min} | recorded: vs master 900×1200 ratio / max / mean |`);
  out("|---|---|---|---|---|---|---|");
  for (const x of rows) {
    const same = x.vs_master_300?.diff_ratio, pair = x.pair_01_02_300?.diff_ratio;
    out(`| ${x.browser} | ${x.style} | ${metric(x.vs_master_300)} | ${metric(x.pair_01_02_300)} | ${same === undefined ? "-" : same <= T.same_max ? "yes" : "**no**"} | ${pair === undefined ? "-" : pair >= T.different_min ? "yes" : "**no**"} | ${metric(x.vs_master_900)} |`);
  }
  if (!rows.length) out("_No rows: the master or every browser failed before measuring._");
  const want = Number(process.env.REL005_EXPECT_ROWS || 0);
  if (want && rows.length !== want) { console.log(`::error::compare: ${rows.length} of ${want} browser × style rows were measured; the missing rows are not passes.`); process.exitCode = 5; }
} else if (kind === "ops") {
  const rows = Array.isArray(data) ? data : [];
  out("\n### Divergence classification against Chromium (diagnostics)\n");
  out("| browser | style | class | first commands frame | first pixels frame | first raster op (index: op) | pixels / max diff |\n|---|---|---|---|---|---|---|");
  for (const x of rows) out(`| ${x.browser} | ${x.style} | ${x.class} | ${x.first_ops_frame ?? "-"} | ${x.first_px_frame ?? "-"} | ${x.raster ? x.raster.op_index + ": " + x.raster.op : x.first_op ? "cmd " + x.first_op.op_index + ": " + x.first_op.chromium + " vs " + x.first_op.other : "-"} | ${x.raster ? x.raster.pixels_differing + " / " + x.raster.max_channel_diff : "-"} |`);
} else if (kind === "styles") {
  const { rows = [], micro = [] } = data;
  out(`\n### Same-dimension metrics per style (diagnostics; gate thresholds read, not changed)\n`);
  out(`| browser | style | repeat (page / fresh) | same at DPR 2 / phone 390 DPR 3 | vs Chromium 900 native ratio (max) | vs Chromium ${T.compare_w} | vs master ${T.compare_w}×${T.compare_h} ratio / max / mean | over same_max | 01 vs 02 ${T.compare_w} | context before option B vs master ${T.compare_w} (same as default?) |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const x of rows) out(`| ${x.browser} | ${x.style} | ${x.repeat_same_page} / ${x.repeat_fresh_context} | ${x.same_at_dpr2} / ${x.same_on_phone_390_dpr3} | ${r(x.vs_chromium_900_native, "diff_ratio")} (${r(x.vs_chromium_900_native, "max_diff")}) | ${r(x.vs_chromium_300, "diff_ratio")} | ${metric(x.vs_master_300)} | ${x.over_same_max} | ${r(x.positive_01_vs_02_300, "diff_ratio")} | ${r(x.legacy_context_vs_master_300 ?? x.software_canvas_vs_master_300, "diff_ratio")} (${x.legacy_context_same_as_default ?? x.software_canvas_same_as_default ?? "-"}) |`);
  if (micro.length) {
    out("\n| browser | micro-repro | pixels differing | max |\n|---|---|---|---|");
    for (const m of micro.filter((x) => !String(x.browser).includes("#"))) out(`| ${m.browser} | ${m.variant} | ${m.pixels} | ${m.max} |`);
  }
} else if (kind === "cost") {
  const rows = Array.isArray(data) ? data : [];
  out("\n### Option B cost: engine context (willReadFrequently) vs before option B (diagnostics, not gated)\n");
  out("| browser | style | context | live ms/frame median / p95 / max (900×1200, 120 frames) | direct 900×1200 ms incl. read-back | direct master 3600×4800 ms incl. read-back (flow) | browser RSS MB before → after |\n|---|---|---|---|---|---|---|");
  for (const x of rows) out(`| ${x.browser} | ${x.style} | ${x.context} | ${x.live_ms_median} / ${x.live_ms_p95} / ${x.live_ms_max} | ${x.direct_900_ms} | ${x.direct_master_ms ?? "-"} | ${x.rss_mb_before ?? "-"} → ${x.rss_mb_after ?? "-"} |`);
} else {
  console.log(`::error::rel005-summary: unknown kind ${kind}`);
  process.exit(2);
}
} catch (e) {
  console.log(`::error::rel005-summary ${kind}: ${file} has an unexpected shape (${String(e.message).split("\n")[0]}).`);
  process.exit(4);
}
