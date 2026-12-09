// Every Worker log line should go through src/lib/log.ts so that #40 part 2
// can enforce one field allow-list there (REL-510a, GeneratedArt/platform#40).
// Files that call console.* directly today are listed below; the list may
// only shrink. A new file that logs directly fails this test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SINK = "src/lib/log.ts";
const LEGACY = new Set([
  "src/ai/training.ts",
  "src/auth/siwe.ts",
  "src/briefs/handlers.ts",
  "src/datasets/handlers.ts",
  "src/galleries/handlers.ts",
  "src/index.ts",
  "src/internal/stats.ts",
  "src/jobs/frozenAudit.ts",
  "src/lib/freeze.ts",
  "src/lib/github.ts",
  "src/lib/metrics.ts",
  "src/lib/pinning.ts",
  "src/lib/sentry.ts",
  "src/lib/uptime.ts",
  "src/projects/ai.ts",
  "src/projects/freeze.ts",
  "src/projects/handlers.ts",
  "src/projects/mint.ts",
  "src/projects/studio.ts",
  "src/render/handlers.ts",
  "src/tokens/handlers.ts",
  "src/users/handlers.ts",
]);

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|js|mjs)$/.test(n) ? [p] : [];
  });
}

const CALL = /\bconsole\.(log|error|warn|info|debug|trace)\s*\(/;

test("no new direct console.* callers outside src/lib/log.ts", () => {
  const direct = walk(join(root, "src"))
    .map((p) => relative(root, p).split("\\").join("/"))
    .filter((r) => r !== SINK && CALL.test(readFileSync(join(root, r), "utf8")));
  const added = direct.filter((r) => !LEGACY.has(r));
  assert.deepEqual(added, [], "log through src/lib/log.ts instead of console.*");
  const gone = [...LEGACY].filter((r) => !direct.includes(r));
  assert.deepEqual(gone, [], "these no longer call console.* directly: remove them from LEGACY");
});
