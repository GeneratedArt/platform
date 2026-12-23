#!/usr/bin/env node
// Read-only production state check (REL-609, GeneratedArt/platform#22).
//
// Runs a fixed list of read-only observations and prints names, counts,
// statuses and hashes only. It never sends POST/PATCH/PUT/DELETE, never runs
// a D1 statement other than SELECT/PRAGMA, never asks for a secret value, and
// refuses any wrangler subcommand outside READ_SUBCOMMANDS.
//
// Usage (from workers/api):
//   node scripts/prod_state_check.mjs --dry-run            # print the plan, execute nothing
//   node scripts/prod_state_check.mjs --only http          # site + API probes, no credentials
//   CLOUDFLARE_API_TOKEN=<read-only> CLOUDFLARE_ACCOUNT_ID=<id> CLOUDFLARE_ZONE_ID=<id> \
//     node scripts/prod_state_check.mjs --out ../../docs/release/observations/$(date -u +%F).json
//   node scripts/prod_state_check.mjs --ledger-diff <observations.json>   # offline, no network
//
// Every observation records {id, kind, target, at (UTC), ok, result | error}.
// Errors are kept as `could not observe` with the reason, never retried with
// a broader permission.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expectedSteps, classifyLedger, snapshotFromRows, MASTER_SQL, COLUMNS_SQL } from "./lib/schema_snapshot.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const SITE_ORIGINS = ["https://generatedart.com", "https://www.generatedart.com"];
export const API_BASE = "https://api.generatedart.com";
export const SITE_PATHS = ["/", "/connect/", "/dashboard/projects/", "/make/", "/orders/", "/how/", "/build.txt"];
export const WORKERS = ["generatedart", "generatedart-api"];
export const D1_NAME = "generatedart";
export const EXPECTED_SECRET_NAMES = [
  "JWT_SECRET", "GITHUB_PAT", "ANTHROPIC_API_KEY", "FAL_KEY", "W3S_TOKEN",
  "PINATA_JWT", "SENTRY_DSN", "SENTRY_DSN_PUBLIC", "SLACK_WEBHOOK_URL",
];
export const MOCK_FLAGS = ["RENDER_MOCK", "TRAINING_MOCK", "AI_MOCK", "GITHUB_MOCK", "PINNING_MOCK"];
// Non-secret vars whose values are compared with the repository.
export const PUBLIC_VARS = [
  "COOKIE_DOMAIN", "ALLOWED_ORIGINS", "CAPTURES_PUBLIC_BASE", "GITHUB_SITE_REPO", "GA_CHAIN_ID",
  "GA_RPC_URL", "ADMIN_USER_IDS", "UPTIME_PUBLIC_BASE", "UPTIME_PROJECT_PROBE_URL", "SENTRY_ENVIRONMENT",
];
export const EXPECTED_BINDINGS = ["DB", "SESSIONS", "RATE_LIMIT", "CAPTURES", "IMAGES", "AI"];

// ---------------------------------------------------------------------------
// Allow-lists. The tests assert every planned step passes these.
// ---------------------------------------------------------------------------
export const READ_SUBCOMMANDS = [
  ["deployments", "list"],
  ["versions", "list"],
  ["secret", "list"],
  ["d1", "list"],
  ["d1", "info"],
  ["d1", "execute"],
  ["d1", "time-travel", "info"],
  ["kv", "namespace", "list"],
  ["r2", "bucket", "list"],
  ["pages", "project", "list"],
  ["whoami"],
];
export const HTTP_METHODS = ["GET", "HEAD", "OPTIONS"];
export const D1_STATEMENT = /^\s*(SELECT|PRAGMA)\b/i;
// Cloudflare REST paths (GET only). {a} = account id, {z} = zone id.
export const REST_PATHS = [
  /^\/accounts\/\{a\}\/workers\/scripts\/[a-z0-9-]+\/settings$/,
  /^\/accounts\/\{a\}\/workers\/scripts\/[a-z0-9-]+\/schedules$/,
  /^\/accounts\/\{a\}\/workers\/account-settings$/,
  /^\/accounts\/\{a\}\/logpush\/jobs$/,
  /^\/accounts\/\{a\}\/pages\/projects$/,
  /^\/accounts\/\{a\}\/r2\/buckets$/,
  /^\/zones\/\{z\}$/,
  /^\/zones\/\{z\}\/dns_records$/,
  /^\/zones\/\{z\}\/workers\/routes$/,
];

export function assertAllowed(step) {
  if (step.kind === "http") {
    if (!HTTP_METHODS.includes(step.method)) throw new Error(`method not allowed: ${step.method}`);
    if (!/^https:\/\//.test(step.url)) throw new Error(`url not https: ${step.url}`);
    return;
  }
  if (step.kind === "wrangler") {
    const ok = READ_SUBCOMMANDS.some((sub) => sub.every((w, i) => step.args[i] === w));
    if (!ok) throw new Error(`wrangler subcommand not allowed: ${step.args.slice(0, 3).join(" ")}`);
    if (step.args[0] === "d1" && step.args[1] === "execute") {
      const cmd = step.args[step.args.indexOf("--command") + 1];
      if (!cmd || !D1_STATEMENT.test(cmd) || /;\s*\S/.test(cmd)) throw new Error(`d1 statement not allowed: ${cmd}`);
      if (step.args.includes("--file")) throw new Error("d1 --file not allowed");
    }
    if (step.args.some((a) => /^(put|delete|create|apply|restore|deploy|rollback|upload|bulk)$/.test(a)))
      throw new Error(`write verb in args: ${step.args.join(" ")}`);
    return;
  }
  if (step.kind === "rest") {
    if (step.method !== "GET") throw new Error(`rest method not allowed: ${step.method}`);
    if (!REST_PATHS.some((re) => re.test(step.path))) throw new Error(`rest path not allowed: ${step.path}`);
    return;
  }
  if (step.kind === "gh") {
    if (step.method !== "GET") throw new Error(`gh method not allowed: ${step.method}`);
    return;
  }
  throw new Error(`unknown step kind: ${step.kind}`);
}

// ---------------------------------------------------------------------------
// Redaction. Output carries names and counts; any value-shaped string that
// slips through is replaced before anything is printed or written.
// ---------------------------------------------------------------------------
const VALUE_SHAPES = [
  /\b[0-9a-f]{32,}\b/gi, // long hex (tokens, keys)
  /\b(sk|pk|rk|whsec|ghp|gho|github_pat|xox[abpr]|AKIA|eyJ)[A-Za-z0-9_\-.]{8,}/g, // common key prefixes, JWTs
  /https:\/\/hooks\.slack\.com\/[^\s"]+/g,
  /https:\/\/[^@\s"]+@[^\s"]*sentry[^\s"]*/g,
];
// Long base64/base64url runs. Only runs mixing upper case, lower case and
// digits count, so identifiers like migration file names are not flagged.
const B64_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
// URL paths and file names are excluded: a run containing "/" with a plain
// lowercase word segment (repos/Owner/platform/...) is a path, not a key.
const isPathLike = (m) => m.includes("/") && m.split("/").some((seg) => /^[a-z][a-z-]{3,}$/.test(seg));
const isKeyLike = (m) => /[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9]/.test(m) && !isPathLike(m);
const HASH_FIELDS = new Set(["sha256", "body_sha256"]);
export function redact(value) {
  if (typeof value === "string") {
    let s = value;
    for (const re of VALUE_SHAPES) s = s.replace(re, "[redacted]");
    return s.replace(B64_RUN, (m) => (isKeyLike(m) ? "[redacted]" : m));
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      // A body hash we computed ourselves is evidence, not a secret.
      out[k] = HASH_FIELDS.has(k) && typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : redact(v);
    }
    return out;
  }
  return value;
}
export function looksLikeSecret(text) {
  const t = text.replace(/"(sha256|body_sha256)":\s*"[0-9a-f]{64}"/g, "");
  if (VALUE_SHAPES.some((re) => new RegExp(re.source, re.flags.replace("g", "")).test(t))) return true;
  return (t.match(B64_RUN) || []).some(isKeyLike);
}

// ---------------------------------------------------------------------------
// The plan.
// ---------------------------------------------------------------------------
export function buildPlan({ only } = {}) {
  const plan = [];
  const want = (k) => !only || only === k;
  if (want("http")) {
    plan.push({ id: "api_health", kind: "http", method: "GET", url: `${API_BASE}/health` });
    plan.push({ id: "api_v1_health_absent", kind: "http", method: "GET", url: `${API_BASE}/v1/health` });
    for (const o of SITE_ORIGINS) {
      plan.push({ id: `cors_${new URL(o).host}`, kind: "http", method: "OPTIONS", url: `${API_BASE}/v1/me`, headers: { Origin: o, "Access-Control-Request-Method": "GET" } });
      for (const p of SITE_PATHS) plan.push({ id: `page_${new URL(o).host}${p}`, kind: "http", method: "GET", url: o + p });
    }
    plan.push({ id: "uptime_probe_target", kind: "http", method: "GET", url: "https://generatedart.com/projects/genesis/" });
  }
  if (want("wrangler")) {
    plan.push({ id: "whoami", kind: "wrangler", args: ["whoami"] });
    for (const w of WORKERS) plan.push({ id: `deployments_${w}`, kind: "wrangler", args: ["deployments", "list", "--name", w, "--json"] });
    plan.push({ id: "secrets_api", kind: "wrangler", args: ["secret", "list", "--name", "generatedart-api", "--format", "json"] });
    plan.push({ id: "d1_list", kind: "wrangler", args: ["d1", "list", "--json"] });
    plan.push({ id: "d1_info", kind: "wrangler", args: ["d1", "info", D1_NAME, "--json"] });
    plan.push({ id: "d1_ledger", kind: "wrangler", args: ["d1", "execute", D1_NAME, "--remote", "--json", "--command", "SELECT name FROM d1_migrations ORDER BY id"] });
    plan.push({ id: "d1_master", kind: "wrangler", args: ["d1", "execute", D1_NAME, "--remote", "--json", "--command", MASTER_SQL] });
    plan.push({ id: "d1_columns", kind: "wrangler", args: ["d1", "execute", D1_NAME, "--remote", "--json", "--command", COLUMNS_SQL] });
    plan.push({ id: "d1_time_travel", kind: "wrangler", args: ["d1", "time-travel", "info", D1_NAME, "--json"] });
    plan.push({ id: "kv_list", kind: "wrangler", args: ["kv", "namespace", "list"] });
    plan.push({ id: "r2_list", kind: "wrangler", args: ["r2", "bucket", "list"] });
    plan.push({ id: "pages_list", kind: "wrangler", args: ["pages", "project", "list", "--json"] });
  }
  if (want("rest")) {
    for (const w of WORKERS) {
      plan.push({ id: `settings_${w}`, kind: "rest", method: "GET", path: `/accounts/{a}/workers/scripts/${w}/settings` });
      plan.push({ id: `schedules_${w}`, kind: "rest", method: "GET", path: `/accounts/{a}/workers/scripts/${w}/schedules` });
    }
    plan.push({ id: "workers_plan", kind: "rest", method: "GET", path: "/accounts/{a}/workers/account-settings" });
    plan.push({ id: "logpush", kind: "rest", method: "GET", path: "/accounts/{a}/logpush/jobs" });
    plan.push({ id: "zone", kind: "rest", method: "GET", path: "/zones/{z}" });
    plan.push({ id: "dns", kind: "rest", method: "GET", path: "/zones/{z}/dns_records" });
    plan.push({ id: "worker_routes", kind: "rest", method: "GET", path: "/zones/{z}/workers/routes" });
  }
  if (want("gh")) {
    plan.push({ id: "gh_deployments", kind: "gh", method: "GET", path: "repos/GeneratedArt/platform/deployments?per_page=5" });
    plan.push({ id: "gh_workflows", kind: "gh", method: "GET", path: "repos/GeneratedArt/platform/actions/workflows" });
  }
  for (const s of plan) assertAllowed(s);
  return plan;
}

// ---------------------------------------------------------------------------
// Summarisers: turn raw responses into names/counts/flags.
// ---------------------------------------------------------------------------
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

export function summarise(step, raw) {
  switch (true) {
    case step.kind === "http": {
      const body = raw.body || "";
      const out = { status: raw.status };
      if (step.method === "OPTIONS") {
        out.allow_origin = raw.headers["access-control-allow-origin"] || null;
        out.allow_credentials = raw.headers["access-control-allow-credentials"] || null;
        out.origin_echoed = out.allow_origin === step.headers.Origin;
      } else {
        out.body_sha256 = sha256(body);
        out.bytes = body.length;
        out.contains_localhost_8787 = body.includes("localhost:8787");
        out.server = raw.headers["server"] || null;
        if (step.id === "api_health") {
          try {
            const j = JSON.parse(body);
            out.health = { ok: j.ok, service: j.service, has_ts: typeof j.ts === "number", env: j.env ?? null };
          } catch {
            out.health = "not json";
          }
        }
        if (step.url.endsWith("/build.txt") && raw.status === 200) out.build_commit = (body.match(/\b[0-9a-f]{7,40}\b/) || [null])[0]?.slice(0, 12) ?? null;
      }
      return out;
    }
    case step.id === "whoami": {
      // Never echo the account e-mail or ids; only whether a login exists.
      const text = (Array.isArray(raw) ? raw.join(" ") : String(raw)).toLowerCase();
      return { authenticated: !/not authenticated|you are not logged in/.test(text) && /logged in|associated with the email|account name/.test(text) };
    }
    case step.id === "secrets_api": {
      const names = (Array.isArray(raw) ? raw : []).map((s) => s.name).sort();
      return {
        names,
        expected_present: EXPECTED_SECRET_NAMES.filter((n) => names.includes(n)),
        expected_missing: EXPECTED_SECRET_NAMES.filter((n) => !names.includes(n)),
        mock_flags_present: MOCK_FLAGS.filter((n) => names.includes(n)),
      };
    }
    case step.id === "d1_ledger":
      return { names: rowsOf(raw).map((r) => r.name) };
    case step.id === "d1_master":
      return { rows: rowsOf(raw).map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name })) };
    case step.id === "d1_columns":
      return { rows: rowsOf(raw).map((r) => ({ tbl: r.tbl, name: r.name, type: r.type, notnull: r.notnull, pk: r.pk })) };
    case step.id === "d1_list":
    case step.id === "kv_list":
    case step.id === "pages_list":
      return { names: (Array.isArray(raw) ? raw : []).map((x) => x.name || x.title || x.Name).filter(Boolean).sort() };
    case step.id === "r2_list":
      return { names: (Array.isArray(raw) ? raw : raw?.buckets || []).map((b) => b.name).sort(), jurisdictions: (raw?.buckets || []).map((b) => b.jurisdiction || null) };
    case step.id.startsWith("settings_"): {
      const bindings = raw?.result?.bindings || [];
      const vars = Object.fromEntries(bindings.filter((b) => b.type === "plain_text" && PUBLIC_VARS.includes(b.name)).map((b) => [b.name, b.text]));
      return {
        binding_names: bindings.filter((b) => !["plain_text", "secret_text", "json"].includes(b.type)).map((b) => `${b.name}:${b.type}`).sort(),
        var_names: bindings.filter((b) => b.type === "plain_text").map((b) => b.name).sort(),
        secret_names: bindings.filter((b) => b.type === "secret_text").map((b) => b.name).sort(),
        public_vars: vars,
        mock_flags_present: bindings.filter((b) => MOCK_FLAGS.includes(b.name)).map((b) => b.name),
        missing_expected_bindings: step.id === "settings_generatedart-api" ? EXPECTED_BINDINGS.filter((n) => !bindings.some((b) => b.name === n)) : [],
      };
    }
    case step.id.startsWith("schedules_"):
      return { crons: (raw?.result?.schedules || []).map((s) => s.cron).sort() };
    case step.id === "logpush":
      return { jobs: (raw?.result || []).map((j) => ({ name: j.name, dataset: j.dataset, enabled: j.enabled, destination_host: hostOf(j.destination_conf) })) };
    case step.id === "zone":
      return { plan: raw?.result?.plan?.name ?? null, status: raw?.result?.status ?? null, name_servers_cloudflare: (raw?.result?.name_servers || []).length > 0 && (raw?.result?.name_servers || []).every((n) => /^[a-z0-9-]+\.ns\.cloudflare\.com$/i.test(n)) };
    case step.id === "dns":
      return {
        records: (raw?.result || []).map((r) => ({
          type: r.type,
          name: r.name,
          proxied: r.proxied ?? null,
          kind: r.type === "TXT" ? txtKind(r.content) : r.type === "CNAME" ? hostOf(r.content) : undefined,
        })),
      };
    case step.id === "worker_routes":
      return { routes: (raw?.result || []).map((r) => ({ pattern: r.pattern, script: r.script })) };
    case step.id === "workers_plan":
      return { keys: Object.keys(raw?.result || {}).sort(), usage_model: raw?.result?.default_usage_model ?? null };
    case step.id.startsWith("deployments_"):
      return { count: Array.isArray(raw) ? raw.length : null, latest_created_on: Array.isArray(raw) && raw[0] ? raw[0].created_on : null };
    case step.id === "gh_deployments":
      return { latest: (raw || []).slice(0, 5).map((d) => ({ env: d.environment, sha: d.sha?.slice(0, 7), at: d.created_at })) };
    case step.id === "gh_workflows":
      return { workflows: (raw?.workflows || []).map((w) => `${w.name} (${w.path})`) };
    default:
      return { keys: raw && typeof raw === "object" ? Object.keys(raw).slice(0, 20) : typeof raw };
  }
}

function rowsOf(raw) {
  // wrangler d1 execute --json returns [{results:[...], success, meta}]
  if (Array.isArray(raw) && raw[0] && Array.isArray(raw[0].results)) return raw[0].results;
  if (Array.isArray(raw)) return raw;
  return [];
}
function hostOf(s) {
  try {
    return new URL(String(s).replace(/^[a-z0-9]+:\/\//, "https://")).host;
  } catch {
    return String(s).split("/")[0];
  }
}
function txtKind(content = "") {
  const c = String(content).replace(/^"|"$/g, "");
  if (c.startsWith("v=spf1")) return "spf";
  if (c.startsWith("v=DMARC1")) return "dmarc";
  if (c.startsWith("v=DKIM1")) return "dkim";
  return "other";
}

// ---------------------------------------------------------------------------
// Default executors (injected in tests).
// ---------------------------------------------------------------------------
export const defaultIo = {
  async http(step) {
    const res = await fetch(step.url, { method: step.method, headers: step.headers || {}, redirect: "manual" });
    const headers = Object.fromEntries(res.headers.entries());
    return { status: res.status, headers, body: step.method === "GET" ? await res.text() : "" };
  },
  async wrangler(step) {
    return new Promise((resolveP, reject) => {
      const p = spawn("npx", ["wrangler", ...step.args], { cwd: pkgDir, env: process.env });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => {
        if (code !== 0) return reject(new Error(`wrangler exit ${code}: ${wranglerReason(err + "\n" + out)}`));
        try {
          resolveP(JSON.parse(out));
        } catch {
          resolveP(out.split("\n").filter(Boolean));
        }
      });
    });
  },
  async rest(step) {
    const a = process.env.CLOUDFLARE_ACCOUNT_ID;
    const z = process.env.CLOUDFLARE_ZONE_ID;
    const t = process.env.CLOUDFLARE_API_TOKEN;
    if (!t) throw new Error("CLOUDFLARE_API_TOKEN not set");
    if (step.path.includes("{a}") && !a) throw new Error("CLOUDFLARE_ACCOUNT_ID not set");
    if (step.path.includes("{z}") && !z) throw new Error("CLOUDFLARE_ZONE_ID not set");
    const url = "https://api.cloudflare.com/client/v4" + step.path.replace("{a}", a).replace("{z}", z);
    const res = await fetch(url, { method: "GET", headers: { Authorization: `Bearer ${t}` } });
    const j = await res.json();
    if (!j.success) throw new Error(`cloudflare api ${res.status}: ${(j.errors || []).map((e) => e.code).join(",")}`);
    return j;
  },
  async gh(step) {
    return new Promise((resolveP, reject) => {
      const p = spawn("gh", ["api", step.path], { env: process.env });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => (code === 0 ? resolveP(JSON.parse(out)) : reject(new Error(`gh exit ${code}: ${err.trim().slice(0, 200)}`))));
    });
  },
  now: () => new Date().toISOString(),
};

export function wranglerReason(text) {
  const clean = String(text).replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split("\n").map((l) => l.trim()).filter(Boolean);
  const pick =
    lines.find((l) => /\[ERROR\]|CLOUDFLARE_API_TOKEN|not authenticated|Authentication|403|401/i.test(l)) ||
    lines.find((l) => !/WARNING|Logs were written|^-+$|wrangler \d/.test(l)) ||
    "no output";
  return redact(pick.replace(/^✘\s*/, "")).slice(0, 200);
}

function errorReason(err) {
  const parts = [err?.message || String(err)];
  if (err?.cause) parts.push(err.cause.code || err.cause.message || String(err.cause));
  return parts.join(": ");
}

export async function runPlan(plan, io = defaultIo) {
  const observations = [];
  for (const step of plan) {
    assertAllowed(step);
    const at = io.now();
    const target = step.url || step.path || `wrangler ${step.args.join(" ")}`;
    try {
      const raw = await io[step.kind](step);
      observations.push({ id: step.id, kind: step.kind, method: step.method || null, target, at, ok: true, result: redact(summarise(step, raw)) });
    } catch (err) {
      observations.push({ id: step.id, kind: step.kind, method: step.method || null, target, at, ok: false, error: `could not observe: ${redact(errorReason(err)).slice(0, 300)}` });
    }
  }
  return observations;
}

// Ledger diff from observations (offline).
export async function ledgerDiff(observations, migrationsDir = join(pkgDir, "migrations")) {
  const by = Object.fromEntries(observations.map((o) => [o.id, o]));
  const { steps, final } = await expectedSteps(migrationsDir);
  const master = by.d1_master?.ok ? by.d1_master.result.rows : null;
  const cols = by.d1_columns?.ok ? by.d1_columns.result.rows : null;
  const ledger = by.d1_ledger?.ok ? by.d1_ledger.result.names : null;
  if (!master || !cols) {
    return {
      observed: false,
      blocked_reason: [by.d1_master?.error, by.d1_columns?.error].filter(Boolean).join("; ") || "d1 schema not observed",
      rows: steps.map((s) => ({ migration: s.migration, status: "unknown", ledger_row: null, missing: [], differing: [] })),
    };
  }
  return { observed: true, rows: classifyLedger(steps, ledger, snapshotFromRows(master, cols), final) };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--ledger-diff")) {
    const obs = JSON.parse(readFileSync(arg("--ledger-diff"), "utf8"));
    const diff = await ledgerDiff(obs.observations || obs);
    console.log(JSON.stringify(diff, null, 2));
    return;
  }
  const plan = buildPlan({ only: arg("--only") });
  if (argv.includes("--dry-run")) {
    for (const s of plan) console.log(`${s.id.padEnd(40)} ${s.kind.padEnd(8)} ${s.method || ""} ${s.url || s.path || "wrangler " + s.args.join(" ")}`);
    console.log(`\n${plan.length} read-only steps; nothing executed (--dry-run).`);
    return;
  }
  const observations = await runPlan(plan);
  const doc = { generated_at: new Date().toISOString(), tool: "workers/api/scripts/prod_state_check.mjs", observations };
  doc.ledger_diff = await ledgerDiff(observations);
  const text = JSON.stringify(doc, null, 2);
  if (looksLikeSecret(text)) throw new Error("refusing to write: output contains a value-shaped string after redaction");
  const out = arg("--out");
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, text + "\n");
    console.log(`wrote ${out}`);
  }
  for (const o of observations) console.log(`${o.ok ? "ok  " : "FAIL"} ${o.id.padEnd(40)} ${o.ok ? JSON.stringify(o.result).slice(0, 120) : o.error}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
