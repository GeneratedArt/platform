// REL-100 (GeneratedArt/platform#100): the deploy docs match the repository.
// Read-only checks over committed files; runs in the site workflow's gate step.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const RUNBOOK = "docs/release/runbook.md";

function codeBlocks(md) {
  return [...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
}

test("README and replit.md do not name Cloudflare Pages as the hosting target", () => {
  for (const f of ["README.md", "replit.md"]) {
    for (const line of read(f).split("\n")) {
      if (!/Cloudflare Pages|pages deploy|pages\.dev/i.test(line)) continue;
      // Allowed only as an explicit negation ("not Cloudflare Pages", "no Pages project").
      assert.match(line, /\bnot\b|\bno\b|unused|instead of|retired/i, `${f}: ${line.trim()}`);
    }
  }
});

test(".replit has no [deployment] block", () => {
  assert.doesNotMatch(read(".replit"), /^\[deployment\]/m);
});

test("runbook has every required section", () => {
  const heads = [...read(RUNBOOK).matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  for (const h of ["Environments", "Build", "Deploy static site", "Deploy API", "Roll back", "Migrations", "Restore"]) {
    assert.ok(heads.some((x) => x === h || x.startsWith(h + " ")), `missing section: ${h}`);
  }
});

test("every wrangler command in the runbook names its environment", () => {
  const offenders = [];
  for (const block of codeBlocks(read(RUNBOOK))) {
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("#") || !/\bwrangler\s+(deploy|rollback|versions|d1|r2|kv|secret|tail)\b/.test(line)) continue;
      if (!/--env(\s|=)/.test(line)) offenders.push(line);
    }
  }
  assert.deepEqual(offenders, []);
});

// The repository root has no package.json: a bare `npx wrangler` there fetches
// the latest wrangler, not the one pinned in workers/api/package-lock.json.
test("every wrangler command in the runbook uses the pinned wrangler (cd workers/api, or --prefix workers/api)", () => {
  const offenders = [];
  for (const block of codeBlocks(read(RUNBOOK))) {
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("#") || !/\bwrangler\s/.test(line)) continue;
      if (!/^cd workers\/api &&/.test(line) && !/npx --prefix workers\/api wrangler\s/.test(line)) offenders.push(line);
    }
  }
  assert.deepEqual(offenders, []);
});

test("GITHUB_SITE_REPO in the runbook matches workers/api/wrangler.toml", () => {
  const toml = read("workers/api/wrangler.toml").match(/^GITHUB_SITE_REPO\s*=\s*"([^"]+)"/m);
  assert.ok(toml, "GITHUB_SITE_REPO not in wrangler.toml");
  const doc = read(RUNBOOK).match(/GITHUB_SITE_REPO = "([^"]+)"/);
  assert.ok(doc, "GITHUB_SITE_REPO not documented in runbook");
  assert.equal(doc[1], toml[1]);
});

test("functions/ is either absent or documented as unused", () => {
  if (!existsSync(join(ROOT, "functions"))) return;
  assert.match(read("README.md"), /functions\/p\/_middleware\.ts`?[^.]*\n?[^.]*unused|unused[^.]*functions\//i);
});

test("relative links in the runbook and README resolve", () => {
  const missing = [];
  for (const f of [RUNBOOK, "README.md"]) {
    const dir = dirname(join(ROOT, f));
    for (const [, target] of read(f).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const path = target.split("#")[0];
      if (path && !existsSync(path.startsWith("/") ? join(ROOT, path) : join(dir, path))) missing.push(`${f} -> ${target}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("the runbook's code fences close, and nothing follows a closing fence on its line", () => {
  let open = false;
  for (const line of read(RUNBOOK).split("\n")) {
    if (!/^\s*```/.test(line)) continue;
    if (open) assert.match(line, /^\s*```\s*$/, line.trim());
    open = !open;
  }
  assert.equal(open, false);
});

test("the runbook lists every secret the API reads", () => {
  const types = read("workers/api/src/types.ts");
  const names = [...types.matchAll(/^\s+([A-Z][A-Z0-9_]*)\??:\s*string/gm)].map((m) => m[1])
    .filter((n) => /(_SECRET|_SECRET_PREV|_SECRET_PREVIOUS|_KEY|_KEY_V\d|_PAT|_JWT|_TOKEN|_SALT|_WEBHOOK_URL|_DSN|_DSN_PUBLIC)$|_API_TOKEN_/.test(n))
    .filter((n) => !["TURNSTILE_SITE_KEY", "TEST_HOOKS_KEY"].includes(n)); // public by design; never set in production
  assert.ok(names.length > 20, "the pattern still finds the secrets");
  const book = read(RUNBOOK);
  assert.deepEqual(names.filter((n) => !book.includes("`" + n + "`")), []);
});
