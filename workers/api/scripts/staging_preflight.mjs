// Staging preflight (REL-002 #23, REL-605 #80, REL-604b #81). Read-only and
// offline: it reads files in this checkout only. It calls no Cloudflare or
// GitHub API, runs no wrangler command and changes nothing.
//
// For every staging requirement in those three issues that the repository can
// state, it reports one of:
//   ok       the repository already has it
//   pending  declared, but waits on a resource OPS creates (a `staging-pending-*`
//            id, an unset var); the owner is named
//   missing  repository work that is not on this tree (a script, a dated record,
//            a rule source); the issue is named
//   gate     a person's action that no file can show (a secret, DNS, Access, a
//            channel, an on-call name); the owner is named
// and an inventory of the G7 alert drill: each condition the drill must induce,
// its rule, whether the rule has a source on this tree, and what can induce it
// locally and in staging.
//
//   node scripts/staging_preflight.mjs [--json] [--strict] [--config PATH]
//
// Exit 0 unless --strict, which exits 1 when anything is not `ok`. Exit 2,
// with one ::error:: line, when the config cannot be read or has no
// [env.staging] or [env.production] section: nothing to check is a failure.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(API, "../..");

export function readEnvs(cfgPath = join(API, "wrangler.toml")) {
  // Lazy import: the pure functions below are testable without wrangler.
  return import("wrangler").then(({ unstable_readConfig }) => {
    const read = (env) => unstable_readConfig({ config: cfgPath, env }, { hideWarnings: true });
    return { staging: read("staging"), production: read("production") };
  });
}

const PENDING = /^staging-pending-/;
const OPS = "OPS";

/** Alert rules and their source, parsed from src/jobs/alertRules.ts. */
export function parseAlertRules(ts) {
  const rules = [];
  const re = /\{\s*id:\s*"([a-z_]+)",\s*code:\s*"([A-Z][0-9])"[^\n]*?source:\s*\{\s*([a-zA-Z]+):\s*("?)([^",}]*)\4/g;
  for (const m of ts.matchAll(re)) rules.push({ id: m[1], code: m[2], source: m[3], pending: m[3] === "pending" ? m[5] : null });
  return rules;
}

// The G7 drill conditions (#81 acceptance), the rule each one proves, and the
// local inducer that exists for it (scripts/alert_rehearsal_local.mjs).
export const G7 = [
  { condition: "bad webhook signatures", rule: "W1", local: "alert_rehearsal_local.mjs (ops_counters webhook_sig_fail)" },
  { condition: "webhook handler error", rule: "W2", local: "alert_rehearsal_local.mjs (ops_counters webhook_handler_error)" },
  { condition: "paid order with a blocked workflow", rule: "S1", local: null },
  { condition: "job frozen in submitting", rule: "S2", local: null },
  { condition: "failed refund", rule: "R1", local: null },
  { condition: "dispute opened", rule: "R3", local: null },
  { condition: "stopped heartbeat", rule: "S6", local: "alert_rehearsal_local.mjs (sweeper heartbeat aged 20 min)" },
];

function binding(cfg, kind, name) {
  return (cfg[kind] ?? []).find((b) => b.binding === name) ?? null;
}

/** Pure: the requirement rows from the parsed config and a file-existence probe. */
export function preflight({ staging, production }, { exists, read, rules }) {
  const rows = [];
  const add = (issue, item, status, detail, owner = "") => rows.push({ issue, item, status, detail, owner });
  const S = staging ?? {};
  const vars = S.vars ?? {};

  // #23: the environment itself.
  add("#23", "[env.staging] in workers/api/wrangler.toml", S.name ? "ok" : "missing", S.name ?? "no env.staging");
  const route = (S.routes ?? []).map((r) => (typeof r === "string" ? r : r.pattern)).join(", ");
  add("#23", "staging API route", route ? "ok" : "missing", route || "none");
  add("#23", "DNS + Cloudflare Access for the staging hosts", "gate", "api.staging / staging.generatedart.com; not readable from files", "owner");
  for (const [b, migrations] of [["DB", "migrations"], ["CONSUMER_DB", "migrations-consumer"]]) {
    const d = binding(S, "d1_databases", b);
    if (!d) add("#23", `D1 ${b}`, "missing", "not bound in env.staging");
    else if (PENDING.test(d.database_id ?? "")) add("#23", `D1 ${b} (${d.database_name})`, "pending", `id ${d.database_id}; migrations_dir ${d.migrations_dir}`, OPS);
    else add("#23", `D1 ${b} (${d.database_name})`, d.migrations_dir === migrations ? "ok" : "missing", `migrations_dir ${d.migrations_dir}`);
  }
  add("#23", "consumer D1 created with EU jurisdiction (read back, names only)", "gate", "jurisdiction is fixed at creation; environments.md records the read-back", OPS);
  for (const b of ["SESSIONS", "RATE_LIMIT"]) {
    const k = binding(S, "kv_namespaces", b);
    add("#23", `KV ${b}`, !k ? "missing" : PENDING.test(k.id ?? "") ? "pending" : "ok", k ? `id ${k.id}` : "not bound", k && PENDING.test(k.id ?? "") ? OPS : "");
  }
  for (const [b, eu] of [["CAPTURES", false], ["CONSUMER_BUCKET", true]]) {
    const r = binding(S, "r2_buckets", b);
    const euOk = !eu || r?.jurisdiction === "eu";
    add("#23", `R2 ${b}`, !r || !euOk ? "missing" : "pending", r ? `${r.bucket_name}${eu ? `, jurisdiction ${r.jurisdiction ?? "none"}` : ""}; bucket created by OPS (not readable from files)` : "not bound", r && euOk ? OPS : "");
  }
  for (const v of ["ENVIRONMENT", "COOKIE_DOMAIN", "ALLOWED_ORIGINS"]) add("#23", `var ${v}`, vars[v] ? "ok" : "missing", vars[v] ? `${v} set` : "unset");
  add("#23", "ENVIRONMENT = staging", vars.ENVIRONMENT === "staging" ? "ok" : "missing", `ENVIRONMENT=${vars.ENVIRONMENT ?? "unset"}`);
  const crons = (S.triggers?.crons ?? []).map((c) => (typeof c === "string" ? c : c.cron));
  add("#23", "cron triggers", crons.length ? "ok" : "missing", crons.join(", ") || "none");
  const shared = [];
  for (const kind of ["d1_databases", "kv_namespaces"]) {
    const ids = new Set((production?.[kind] ?? []).map((x) => x.database_id ?? x.id));
    for (const x of S[kind] ?? []) if (ids.has(x.database_id ?? x.id)) shared.push(x.binding);
  }
  const buckets = new Set((production?.r2_buckets ?? []).map((x) => x.bucket_name));
  for (const x of S.r2_buckets ?? []) if (buckets.has(x.bucket_name)) shared.push(x.binding);
  add("#23", "staging shares no id or bucket with production", shared.length ? "missing" : "ok", shared.length ? `shared: ${shared.join(", ")}` : "none shared");
  add("#23", "secret JWT_SECRET (staging, differs from production)", "gate", "wrangler secret put JWT_SECRET --env staging", OPS);
  add("#23", "site [env.staging] in wrangler.toml (repo root)", /\[env\.staging\]/.test(read("wrangler.toml") ?? "") ? "ok" : "missing", "static-site Worker");
  add("#23", "_config.staging.yml", exists("_config.staging.yml") ? "ok" : "missing", "noindex build");
  add("#23", "staging smoke workflow", exists(".github/workflows/staging-smoke.yml") ? "ok" : "missing", ".github/workflows/staging-smoke.yml");
  add("#23", "repository variables STAGING_API_BASE / STAGING_SITE_BASE", "gate", "the smoke skips until both are set (not readable from files)", "owner");
  add("#23", "migration wrapper with Time Travel bookmark", exists("workers/api/scripts/migrate_with_bookmark.sh") ? "ok" : "missing", "scripts/migrate_with_bookmark.sh");
  add("#23", "bookmark drill on the staging maker D1", "gate", "needs the staging D1 above", OPS);

  // #80: backups and the restore drill.
  const bk = binding(S, "r2_buckets", "CONSUMER_BACKUPS");
  add("#80", "R2 CONSUMER_BACKUPS (EU)", !bk ? "missing" : bk.jurisdiction !== "eu" ? "missing" : "pending", bk ? `${bk.bucket_name}, jurisdiction ${bk.jurisdiction ?? "none"}; create + 30-day lifecycle` : "not bound", bk?.jurisdiction === "eu" ? OPS : "");
  const wf = (S.workflows ?? []).find((w) => w.class_name === "BackupWorkflow");
  add("#80", "BackupWorkflow binding", wf ? "ok" : "missing", wf ? wf.name : "none");
  add("#80", "nightly cron 0 4 * * *", crons.includes("0 4 * * *") ? "ok" : "missing", "");
  for (const v of ["BACKUP_ENABLED", "BACKUP_D1_DATABASE_ID", "CF_ACCOUNT_ID", "ORDERED_MASTER_LOCK_DAYS"]) add("#80", `var ${v}`, vars[v] ? "ok" : "pending", vars[v] ? "set" : "unset in env.staging.vars", vars[v] ? "" : OPS);
  add("#80", "secret CF_API_TOKEN_D1_EXPORT (D1 export only)", "gate", "wrangler secret put --env staging", OPS);
  add("#80", "bucket lock on masters/ordered/ only", "gate", "check_storage_rules.mjs reads it from the account", OPS);
  const drill = read("workers/api/scripts/restore_drill.sh") ?? "";
  add("#80", "restore_drill.sh refuses any --env but staging", drill && /refuses --env/.test(drill) ? "ok" : "missing", "scripts/restore_drill.sh");
  add("#80", "replay_deletion_ledger.mjs (drill step 4)", exists("workers/api/scripts/replay_deletion_ledger.mjs") ? "ok" : "missing", "named in #80 and restore-runbook.md step 3; needs the REL-309 deletion ledger", "REL-309 #77 owner");
  add("#80", "restore-runbook.md", exists("docs/release/restore-runbook.md") ? "ok" : "missing", "");
  const records = (dir, re) => (exists(dir) ? readdirSync(join(ROOT, dir)).filter((f) => re.test(f)) : []);
  const g6 = records("docs/release", /^restore-drill-\d{4}-\d{2}-\d{2}\.md$/);
  add("#80", "G6 dated restore drill record", g6.length ? "ok" : "gate", g6.join(", ") || "none; staging drill run by OPS with the owner", "OPS + owner");

  // #81: alerts and the G7 drill.
  add("#81", "scripts/alert_drill.mjs (G7 staging driver)", exists("workers/api/scripts/alert_drill.mjs") ? "ok" : "missing", "named in #81; never committed on any branch", "S02 + S10");
  add("#81", "alert deploy guard (check_alert_config.mjs)", exists("workers/api/scripts/check_alert_config.mjs") ? "ok" : "missing", "");
  add("#81", "alert-runbook.md", exists("docs/release/alert-runbook.md") ? "ok" : "missing", "");
  add("#81", "ALERT_MOCK absent in production vars", production?.vars?.ALERT_MOCK ? "missing" : "ok", "");
  add("#81", "staging alert destination (ALERT_EMAIL_TO or a webhook secret)", vars.ALERT_EMAIL_TO ? "ok" : "gate", vars.ALERT_EMAIL_TO ? "ALERT_EMAIL_TO set" : "channel and on-call chosen by OPS; must not be a production channel", OPS);
  for (const v of ["PRODUCTION_SLA_DAYS", "REFUND_PENDING_HOURS"]) add("#81", `var ${v}`, vars[v] ? "ok" : "pending", vars[v] ? "set" : "unset (code default applies); OPS confirms thresholds", vars[v] ? "" : OPS);
  const pend = rules.filter((r) => r.pending);
  add("#81", "every rule has a source on this tree", pend.length ? "missing" : "ok", pend.length ? `unavailable: ${pend.map((r) => `${r.code} (${r.pending})`).join(", ")}` : "all live", pend.length ? "S10 (#238 closed)" : "");
  const g7 = records("docs/release", /^alert-drill-\d{4}-\d{2}-\d{2}\.md$/);
  add("#81", "G7 dated alert drill record", g7.length ? "ok" : "gate", g7.join(", ") || "none; needs the driver, the staging env and a channel", "OPS");

  const drillRows = G7.map((g) => {
    const r = rules.find((x) => x.code === g.rule);
    return { ...g, rule_id: r?.id ?? "?", source: !r ? "no rule" : r.pending ? `unavailable (table: ${r.pending})` : "live", staging: exists("workers/api/scripts/alert_drill.mjs") ? "alert_drill.mjs" : "none (alert_drill.mjs missing)" };
  });
  return { rows, drill: drillRows };
}

function fileProbe() {
  return {
    exists: (p) => existsSync(join(ROOT, p)),
    read: (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), "utf8") : null),
    rules: parseAlertRules(readFileSync(join(API, "src/jobs/alertRules.ts"), "utf8")),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const ci = args.indexOf("--config");
  let envs;
  try {
    envs = await readEnvs(ci >= 0 ? resolve(args[ci + 1] ?? "") : undefined);
  } catch (e) {
    const why = String(e?.message ?? e).split("\n").map((l) => l.trim()).find((l) => l.startsWith("- ")) ?? String(e?.message ?? e).split("\n")[0];
    console.error(`::error::staging preflight: cannot read the staging config: ${why.replace(/^- /, "")}`);
    process.exit(2);
  }
  const out = preflight(envs, fileProbe());
  if (args.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else {
    for (const r of out.rows) console.log(`${r.status.padEnd(8)} ${r.issue}  ${r.item}${r.detail ? ` — ${r.detail}` : ""}${r.owner ? ` [${r.owner}]` : ""}`);
    console.log("\nG7 drill inventory (#81):");
    for (const d of out.drill) console.log(`  ${d.rule} ${d.rule_id.padEnd(28)} ${d.condition.padEnd(36)} source: ${d.source}; local: ${d.local ?? "none"}; staging: ${d.staging}`);
    const n = (s) => out.rows.filter((r) => r.status === s).length;
    console.log(`\nok ${n("ok")} · pending ${n("pending")} · missing ${n("missing")} · gate ${n("gate")}  (read-only, offline)`);
  }
  if (args.includes("--strict") && out.rows.some((r) => r.status !== "ok")) process.exit(1);
}
