// REL-003 (GeneratedArt/platform#24): scripts/tap_guard.mjs on real node:test
// output. Each case runs a throwaway test file in a temp dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTap } from "../tap_guard.mjs";

const guard = resolve(dirname(fileURLToPath(import.meta.url)), "..", "tap_guard.mjs");
function tapOf(src) {
  const d = mkdtempSync(join(tmpdir(), "ga-tap-"));
  writeFileSync(join(d, "x.test.mjs"), src);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // run as a top-level node --test, not a subtest
  return spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(d, "x.test.mjs")], { encoding: "utf8", env }).stdout;
}
const PROJ = ["chromium-1440", "chromium-390", "webkit-1440"];
const projects = (skip = {}) =>
  `import { test } from "node:test";\n` +
  PROJ.map((p) => `test("journey · ${p}", { skip: ${JSON.stringify(skip[p] ?? false)} }, () => {});`).join("\n");

test("all projects passed: ok", () => {
  const r = checkTap(tapOf(projects()), { minPass: 3, projects: PROJ });
  assert.deepEqual(r.errors, []);
});

test("a missing engine (skipped project) fails, naming the project", () => {
  const r = checkTap(tapOf(projects({ "webkit-1440": "webkit not installed" })), { projects: PROJ });
  assert.ok(r.errors.some((e) => /skipped/.test(e)));
  assert.ok(r.errors.some((e) => /project webkit-1440 did not pass/.test(e)));
});

test("a project that silently dropped out of the matrix fails", () => {
  const r = checkTap(tapOf(projects()), { projects: [...PROJ, "webkit-320"] });
  assert.deepEqual(r.errors, ["project webkit-320 did not pass (missing, skipped or failed)"]);
});

test("a skipped describe fails (its `# skipped` count is 0; the SKIP line is caught)", () => {
  const tap = tapOf(`import { describe, it } from "node:test";\ndescribe.skip("suite", () => { it("a", () => {}); });\nit("runs", () => {});`);
  assert.match(tap, /^# skipped 0$/m, "node reports 0 skipped for a skipped describe");
  assert.ok(checkTap(tap).errors.some((e) => /SKIP directive/.test(e)));
});

test("a file with no tests passes the inline guard but not --min-pass", () => {
  const tap = tapOf(`if (process.env.NEVER) (await import("node:test")).test("x", () => {});`);
  // node --test counts the empty file as one passing test.
  assert.match(tap, /^# pass 1$/m);
  assert.deepEqual(checkTap(tap, { minPass: 1 }).errors, []);
  assert.ok(checkTap(tap, { minPass: 2 }).errors.some((e) => /1 top-level test\(s\) passed, at least 2/.test(e)));
});

test("a timeout is a failure with the reason in the report", () => {
  const tap = tapOf(`import { test } from "node:test";\ntest("slow", { timeout: 50 }, () => new Promise((r) => setTimeout(r, 1000)));`);
  assert.match(tap, /test timed out after 50ms/);
  assert.ok(checkTap(tap).errors.length >= 1);
});

test("CLI: exit 1 with ::error:: lines; exit 0 when clean; exit 2 on bad args", () => {
  const d = mkdtempSync(join(tmpdir(), "ga-tap-"));
  writeFileSync(join(d, "bad.tap"), tapOf(projects({ "chromium-390": "x" })));
  writeFileSync(join(d, "good.tap"), tapOf(projects()));
  const bad = spawnSync(process.execPath, [guard, join(d, "bad.tap"), "--project", "chromium-390"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /::error::.*project chromium-390 did not pass/);
  assert.equal(spawnSync(process.execPath, [guard, join(d, "good.tap"), "--min-pass", "3"], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync(process.execPath, [guard], { encoding: "utf8" }).status, 2);
});

test("--allow-skip: a known conditional skip passes; an unexplained one still fails", () => {
  const src =
    `import { test } from "node:test";\n` +
    `test("built site", { skip: "SITE_DIR not set or not built" }, () => {});\n` +
    `test("sandbox contract", { skip: "no sandbox key in this job" }, () => {});\n` +
    `test("real", () => {});\n`;
  const tap = tapOf(src);
  const allowSkips = ["SITE_DIR not set or not built", "no sandbox key in this job"];
  assert.deepEqual(checkTap(tap, { allowSkips }).errors, []);
  assert.equal(checkTap(tap, { allowSkips }).allowedSkips, 2);
  // Without the allow-list every skip fails, as before.
  assert.ok(checkTap(tap).errors.some((e) => /2 test\(s\) skipped/.test(e)));
  // Only one reason allowed: the other skip is reported by its line.
  const one = checkTap(tap, { allowSkips: [allowSkips[0]] }).errors;
  assert.ok(one.some((e) => /SKIP directive: .*sandbox contract/.test(e)));
  assert.ok(!one.some((e) => /SKIP directive: .*built site/.test(e)));
  // A skip with a new reason is unexplained even with the list.
  const other = tapOf(`import { test } from "node:test";\ntest("x", { skip: "flaky, skip for now" }, () => {});`);
  assert.ok(checkTap(other, { allowSkips }).errors.some((e) => /SKIP directive: .*flaky/.test(e)));
});

test("--allow-skip does not hide a skipped project", () => {
  const r = checkTap(tapOf(projects({ "webkit-1440": "SITE_DIR not set or not built" })), {
    projects: PROJ,
    allowSkips: ["SITE_DIR not set or not built"],
  });
  assert.ok(r.errors.some((e) => /project webkit-1440 did not pass/.test(e)));
});

test("CLI --allow-skip", () => {
  const d = mkdtempSync(join(tmpdir(), "ga-tap-"));
  writeFileSync(join(d, "s.tap"), tapOf(`import { test } from "node:test";\ntest("a", { skip: "no sandbox key in this job" }, () => {});\ntest("b", () => {});`));
  const run = (...a) => spawnSync(process.execPath, [guard, join(d, "s.tap"), ...a], { encoding: "utf8" });
  assert.equal(run().status, 1);
  const ok = run("--allow-skip", "no sandbox key in this job");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /1 allowed/);
});
