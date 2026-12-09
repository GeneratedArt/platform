#!/usr/bin/env node
// Compare R2 lock and lifecycle rules with docs/release/storage-rules.md
// (REL-605 #80).
//
//   node scripts/check_storage_rules.mjs --env staging --actual rules.json
//   node scripts/check_storage_rules.mjs --env staging --api      (read-only GETs; needs CF_ACCOUNT_ID and a token)
//
// `--actual` takes {bucket: {lock: [...], lifecycle: [...]}} in the API's
// shape (or the normalised one) so the comparison is testable offline. With
// --api the script only issues GET requests to the R2 lock and lifecycle
// endpoints; the response shape is grade C until read against a real bucket,
// and the output says so.

import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = join(pkgDir, "..", "..", "docs", "release", "storage-rules.md");

/** Intended rules from the Markdown table, for one environment. */
export function intendedRules(markdown, env, vars = {}) {
  const suffix = env === "production" ? "" : `-${env}`;
  const rules = [];
  for (const line of markdown.split("\n")) {
    const m = /^\|\s*(generatedart-[a-z-]+)\{env\}\s*\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/.exec(line);
    if (!m) continue;
    const [, base, prefix, lock, lifecycle] = m;
    let lockDays = null;
    if (lock !== "none") {
      const d = /^days\((\w+)\)$/.exec(lock);
      if (!d) throw new Error(`storage-rules.md: unreadable lock "${lock}" for ${prefix}`);
      const v = vars[d[1]];
      lockDays = v === undefined || v === "" ? { unset: d[1] } : Number(v);
    }
    const age = /^delete after (\d+) days$/.exec(lifecycle);
    // "none", "delete after N days", or anything else: owned by another
    // issue (e.g. "per REL-307 (#53)") and not checked here yet.
    const lifecycleDeferred = !age && lifecycle !== "none" ? lifecycle : null;
    rules.push({ bucket: base + suffix, prefix, lockDays, deleteAfterDays: age ? Number(age[1]) : null, lifecycleDeferred });
  }
  return rules;
}

/** Normalise API responses (grade C shapes) to [{prefix, days}] lists. */
export function normaliseLock(rules = []) {
  return rules
    .filter((r) => r.enabled !== false)
    .map((r) => ({ prefix: r.prefix ?? r.conditions?.prefix ?? "", days: r.days ?? (r.condition?.type === "Age" ? Math.round((r.condition.maxAgeSeconds ?? 0) / 86400) : r.condition?.type === "Indefinite" ? Infinity : null) }));
}
export function normaliseLifecycle(rules = []) {
  return rules
    .filter((r) => r.enabled !== false)
    .map((r) => {
      const c = r.deleteObjectsTransition?.condition;
      return { prefix: r.prefix ?? r.conditions?.prefix ?? "", days: r.days ?? (c?.type === "Age" ? Math.round((c.maxAge ?? 0) / 86400) : null) };
    })
    .filter((r) => r.days !== null);
}

const covers = (rulePrefix, prefix) => prefix.startsWith(rulePrefix);

export function compareRules(intended, actual) {
  const problems = [];
  const buckets = [...new Set(intended.map((r) => r.bucket))];
  for (const bucket of buckets) {
    const want = intended.filter((r) => r.bucket === bucket);
    const have = actual[bucket];
    if (!have) {
      problems.push(`${bucket}: not found`);
      continue;
    }
    const locks = normaliseLock(have.lock);
    const lifes = normaliseLifecycle(have.lifecycle);
    for (const r of want) {
      const lockOn = locks.filter((l) => covers(l.prefix, r.prefix));
      if (r.lockDays && typeof r.lockDays === "object") problems.push(`${bucket}/${r.prefix}: lock length ${r.lockDays.unset} is not set (owner decision)`);
      else if (r.lockDays === null && lockOn.length) problems.push(`${bucket}/${r.prefix}: has a lock (${lockOn.map((l) => l.prefix || "(whole bucket)").join(", ")}) but must have none`);
      else if (typeof r.lockDays === "number" && !lockOn.some((l) => l.days === r.lockDays)) problems.push(`${bucket}/${r.prefix}: lock of ${r.lockDays} days missing`);
      const lifeOn = lifes.filter((l) => covers(l.prefix, r.prefix));
      if (r.deleteAfterDays === null && !r.lifecycleDeferred && lifeOn.length && r.lockDays === null) {
        // A lifecycle the table does not name is only reported where no other row owns it.
        if (!want.some((o) => o !== r && o.deleteAfterDays !== null && lifeOn.some((l) => l.prefix === o.prefix))) problems.push(`${bucket}/${r.prefix}: unexpected lifecycle (${lifeOn.map((l) => `${l.days}d`).join(", ")})`);
      }
      if (r.deleteAfterDays !== null && !lifeOn.some((l) => l.days === r.deleteAfterDays)) problems.push(`${bucket}/${r.prefix}: lifecycle "delete after ${r.deleteAfterDays} days" missing`);
    }
    // A lock is allowed only on exactly a prefix whose row asks for one.
    for (const l of locks) if (!want.some((r) => r.lockDays !== null && r.prefix === l.prefix)) problems.push(`${bucket}: extra lock on "${l.prefix || "(whole bucket)"}"`);
  }
  return problems;
}

async function readApi(buckets) {
  const account = process.env.CF_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
  if (!account || !token) throw new Error("--api needs CF_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (read-only)");
  const out = {};
  for (const b of buckets) {
    const get = async (what) => {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${b}/${what}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "cf-r2-jurisdiction": "eu" },
      });
      if (res.status === 404) return null;
      const j = await res.json();
      if (!j.success) throw new Error(`${b} ${what}: ${(j.errors || []).map((e) => e.code).join(",")}`);
      return j.result?.rules ?? [];
    };
    const lock = await get("lock");
    const lifecycle = await get("lifecycle");
    if (lock !== null || lifecycle !== null) out[b] = { lock: lock ?? [], lifecycle: lifecycle ?? [] };
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const env = arg("--env") || "staging";
  const intended = intendedRules(readFileSync(DOC, "utf8"), env, process.env);
  let actual;
  if (arg("--actual")) actual = JSON.parse(readFileSync(arg("--actual"), "utf8"));
  else if (argv.includes("--api")) {
    actual = await readApi([...new Set(intended.map((r) => r.bucket))]);
    console.log("note: R2 lock/lifecycle response shapes are grade C until confirmed against a real bucket");
  } else {
    console.error("usage: check_storage_rules.mjs --env ENV (--actual file.json | --api)");
    process.exit(2);
  }
  const problems = compareRules(intended, actual);
  for (const p of problems) console.log(`PROBLEM ${p}`);
  console.log(problems.length ? `storage rules (${env}): FAIL` : `storage rules (${env}): OK`);
  process.exit(problems.length ? 1 : 0);
}
