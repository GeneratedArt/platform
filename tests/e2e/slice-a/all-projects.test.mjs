// REL-003 (GeneratedArt/platform#24): CI must run every Slice A project, not
// only report them. projects.mjs turns an engine that cannot launch into a
// skipped test, which keeps `node --test` green, so a broken
// `playwright install` would drop three projects without failing the job.
// On GitHub Actions this test fails instead: each engine in ENGINES must be
// runnable and SLICE_A_ENGINES must not narrow the list. Off CI it is skipped,
// so a local run with one engine still works.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, PROJECTS, SIZES, engineUnavailable } from "./projects.mjs";

const onCi = process.env.GITHUB_ACTIONS === "true";

test("the project list is Chromium and WebKit at 1440, 390 and 320: six projects", () => {
  assert.deepEqual(ENGINES, ["chromium", "webkit"]);
  assert.deepEqual(SIZES.map((s) => s.id), ["1440", "390", "320"]);
  assert.deepEqual(PROJECTS.map((p) => p.name), [
    "chromium-1440", "chromium-390", "chromium-320", "webkit-1440", "webkit-390", "webkit-320",
  ]);
});

test("on CI every engine can launch, so no project is skipped", { skip: onCi ? false : "not on GitHub Actions" }, () => {
  assert.equal(process.env.SLICE_A_ENGINES ?? null, null, "SLICE_A_ENGINES narrows the engines on CI");
  const missing = ENGINES.map((e) => [e, engineUnavailable(e)]).filter(([, why]) => why);
  assert.deepEqual(missing, [], `engines that would be skipped: ${missing.map(([e, why]) => `${e} (${why})`).join("; ")}`);
});
