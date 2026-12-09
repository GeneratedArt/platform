#!/usr/bin/env node
// Migration gate (REL-003, GeneratedArt/platform#24).
//
//   node scripts/check_migrations.mjs [repoRoot]          # verify
//   node scripts/check_migrations.mjs --write [repoRoot]  # (re)write migrations.sha256 for new maker files only
//
// - workers/api/migrations/0001-0021 are frozen: their sha256 must equal
//   workers/api/migrations.sha256 (outside migrations/, which wrangler
//   and the consumer tests treat as SQL only). A file listed there may never change.
// - A new maker migration (0022+) must ship a down file at
//   workers/api/migrations/down/NNNN_name.down.sql and be added to migrations.sha256.
// - Every workers/api/migrations-consumer/NNNN_name.sql has
//   workers/api/migrations-consumer/down/NNNN_name.down.sql.
// Exit 0 clean, 1 violations.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FROZEN_UNTIL = 21;
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const migs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort() : []);

export function parseChecksums(text) {
  const m = new Map();
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const [hash, file] = t.split(/\s+/);
    m.set(file, hash);
  }
  return m;
}

export function checkMigrations(root) {
  const problems = [];
  const maker = join(root, "workers/api/migrations");
  const consumer = join(root, "workers/api/migrations-consumer");
  const sumsPath = join(root, "workers/api/migrations.sha256");
  if (!existsSync(sumsPath)) return { problems: ["workers/api/migrations.sha256 missing"] };
  const sums = parseChecksums(readFileSync(sumsPath, "utf8"));
  for (const [file, hash] of sums) {
    const p = join(maker, file);
    if (!existsSync(p)) problems.push(`migrations/${file}: listed in migrations.sha256 but deleted`);
    else if (sha(p) !== hash) problems.push(`migrations/${file}: edited after it was recorded; add a new migration instead`);
  }
  for (const f of migs(maker)) {
    const n = Number(f.slice(0, 4));
    if (n <= FROZEN_UNTIL && !sums.has(f)) problems.push(`migrations/${f}: frozen file missing from migrations.sha256`);
    if (n > FROZEN_UNTIL) {
      if (!existsSync(join(maker, "down", f.replace(/\.sql$/, ".down.sql")))) problems.push(`migrations/${f}: new migration lacks down/${f.replace(/\.sql$/, ".down.sql")}`);
      if (!sums.has(f)) problems.push(`migrations/${f}: not in migrations.sha256 (run scripts/check_migrations.mjs --write)`);
    }
  }
  for (const f of migs(consumer)) {
    if (!existsSync(join(consumer, "down", f.replace(/\.sql$/, ".down.sql")))) problems.push(`migrations-consumer/${f}: lacks down/${f.replace(/\.sql$/, ".down.sql")}`);
  }
  const nums = migs(consumer).map((f) => f.slice(0, 4));
  for (const n of new Set(nums)) if (nums.filter((x) => x === n).length > 1) problems.push(`migrations-consumer: number ${n} used twice; claim numbers on #23`);
  return { problems };
}

export function writeChecksums(root) {
  const maker = join(root, "workers/api/migrations");
  const sumsPath = join(root, "workers/api/migrations.sha256");
  const existing = existsSync(sumsPath) ? parseChecksums(readFileSync(sumsPath, "utf8")) : new Map();
  const lines = ["# sha256 of each maker migration. Recorded files never change (REL-003 #24).", "# Add new files with: node scripts/check_migrations.mjs --write"];
  for (const f of migs(maker)) lines.push(`${existing.get(f) || sha(join(maker, f))}  ${f}`);
  writeFileSync(sumsPath, lines.join("\n") + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = resolve(args.find((a) => !a.startsWith("--")) || join(dirname(fileURLToPath(import.meta.url)), ".."));
  if (args.includes("--write")) writeChecksums(root);
  const { problems } = checkMigrations(root);
  for (const p of problems) console.error(`::error::${p}`);
  console.log(problems.length ? `${problems.length} migration problem(s)` : "migrations ok");
  process.exit(problems.length ? 1 : 0);
}
