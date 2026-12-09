// REL-611 (GeneratedArt/platform#100): every command the runbook gives runs
// as written against the scripts in this repository. Read-only checks over
// committed files; docs.test.mjs checks the sections and the environments.
//
// Found when this test was written: `npm run migrate:consumer:prod` (and
// `migrate:prod`) call migrate_with_bookmark.sh without `--yes`, and the
// wrapper refuses a production apply without `--yes` and
// MIGRATE_APPROVED_BY, so the runbook line as given always stopped. The
// restore drill as given is a dry run; --execute needs DRILL_OPERATOR.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const RUNBOOK = read("docs/release/runbook.md");
const API_SCRIPTS = JSON.parse(read("workers/api/package.json")).scripts;

/** Each shell command in a fenced block or an inline code span, with the directory it runs in.
 *  Inline spans are prose mentions: checked for existence, not for their flags. */
function commands(md) {
  const out = [];
  const lines = [
    ...[...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n").map((l) => [l, true])),
    ...[...md.matchAll(/`([^`\n]*(?:npm run|bash |node )[^`\n]*)`/g)].map((m) => [m[1], false]),
  ];
  for (const [raw, fenced] of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let dir = ".";
    for (const part of line.split("&&").map((s) => s.trim())) {
      const cd = /^cd\s+(\S+)$/.exec(part);
      if (cd) { dir = cd[1]; continue; }
      out.push({ dir, cmd: part, line, fenced });
    }
  }
  return out;
}

const ALL = commands(RUNBOOK);

test("every `npm run <script>` in the runbook names a script of workers/api and runs from workers/api/", () => {
  const runs = ALL.filter((c) => /\bnpm run\s+\S+/.test(c.cmd));
  assert.ok(runs.length >= 4, "the runbook names its npm scripts");
  for (const c of runs) {
    const name = /\bnpm run\s+(\S+)/.exec(c.cmd)[1];
    assert.ok(API_SCRIPTS[name], `${c.line}: no script "${name}" in workers/api/package.json`);
    // An inline mention may leave the directory implicit only if the runbook says the commands run from workers/api/.
    if (c.dir === ".") assert.match(RUNBOOK, /run (?:it|them|these|npm scripts) from `workers\/api\/`/i, `${c.line}: say where it runs`);
    else assert.equal(c.dir, "workers/api", c.line);
  }
});

test("every script path the runbook runs exists, relative to the directory it runs in", () => {
  for (const c of ALL) {
    const m = /(?:^|\s)(?:bash|node)\s+(\S+\.(?:sh|mjs))/.exec(c.cmd);
    if (!m) continue;
    assert.ok(existsSync(join(ROOT, c.dir, m[1])), `${c.line}: ${join(c.dir, m[1])} does not exist`);
  }
});

test("a production migration in the runbook carries --yes and MIGRATE_APPROVED_BY, as the wrapper requires", () => {
  const wrapper = read("workers/api/scripts/migrate_with_bookmark.sh");
  assert.match(wrapper, /production apply needs --yes/, "the wrapper still refuses a production apply without --yes");
  const prod = ALL.filter((c) => c.fenced && /migrate:(?:consumer:)?prod\b|migrate_with_bookmark\.sh\s+\S+\s+production/.test(c.cmd));
  assert.ok(prod.length >= 2, "both production databases have a command");
  for (const c of prod) {
    assert.match(c.cmd, /MIGRATE_APPROVED_BY=/, `${c.line}: no MIGRATE_APPROVED_BY`);
    assert.match(c.cmd, /--yes\b/, `${c.line}: no --yes`);
    // npm passes arguments to the script only after `--`.
    if (/npm run/.test(c.cmd)) assert.match(c.cmd, /npm run \S+ -- --yes\b/, `${c.line}: --yes must follow "--"`);
  }
});

test("the restore drill line says it is a dry run, and --execute needs DRILL_OPERATOR", () => {
  const drill = ALL.filter((c) => c.fenced && /restore_drill\.sh/.test(c.cmd));
  assert.ok(drill.length >= 1);
  assert.ok(drill.some((c) => /--execute/.test(c.cmd) && /DRILL_OPERATOR=/.test(c.cmd)), "an executing drill line sets DRILL_OPERATOR");
  assert.match(read("workers/api/scripts/restore_drill.sh"), /set DRILL_OPERATOR/, "the script still requires it");
});

// #100 acceptance, link check row: README.md, AUDIT.md and every page under docs/release/
// (docs.test.mjs covers the runbook and README only). Fenced code is not a link.
test("relative links in README.md, AUDIT.md and docs/release/ resolve", async () => {
  const { readdirSync } = await import("node:fs");
  const pages = ["README.md", "AUDIT.md", ...readdirSync(join(ROOT, "docs/release"), { recursive: true }).filter((f) => String(f).endsWith(".md")).map((f) => `docs/release/${f}`)];
  const missing = [];
  let links = 0;
  for (const f of pages) {
    assert.ok(existsSync(join(ROOT, f)), `${f} exists`);
    const text = readFileSync(join(ROOT, f), "utf8").replace(/```[\s\S]*?```/g, "");
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      links++;
      const p = decodeURI(target.split("#")[0]);
      if (p && !existsSync(p.startsWith("/") ? join(ROOT, p) : join(ROOT, dirname(f), p))) missing.push(`${f} -> ${target}`);
    }
  }
  assert.ok(pages.length > 2 && links > 0, "the check read pages and links");
  assert.deepEqual(missing, []);
});

// #100 acceptance, config row: grant_curator.sh (while present) names production for --remote.
test("grant_curator.sh passes --env production for a remote run", () => {
  const f = join(ROOT, "workers/api/scripts/grant_curator.sh");
  if (!existsSync(f)) return;
  assert.match(readFileSync(f, "utf8"), /--remote\)\s*TARGET="--env production --remote"/);
});
