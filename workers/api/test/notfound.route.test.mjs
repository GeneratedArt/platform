// REL-601 (#95): the 404 fallback router, moved out of 404.html's inline script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../client/notfound.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const { route } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("old pretty paths go to their canonical query pages", () => {
  const cases = {
    "/briefs/12/": "/briefs/show/?id=12",
    "/briefs/12": "/briefs/show/?id=12",
    "/mint/7/": "/mint/?id=7",
    "/galleries/tide-studies/": "/galleries/show/?slug=tide-studies",
    "/galleries/tide-studies/edit/": "/galleries/edit/?slug=tide-studies",
    "/@Synthetic.Handle/": "/u/?handle=synthetic.handle",
    "/%40synthetic-handle/": "/u/?handle=synthetic-handle",
  };
  for (const [p, to] of Object.entries(cases)) assert.deepEqual(route(p), { kind: "redirect", to }, p);
});

test("/p/{id}/ mounts the project page in place", () => {
  assert.deepEqual(route("/p/314/"), { kind: "project", id: "314" });
});

test("reserved gallery words, bad shapes and unknown paths are not found", () => {
  for (const p of ["/galleries/new/", "/galleries/show/", "/galleries/edit/", "/p/abc/", "/mint/1/2/", "/@/", "/@" + "a".repeat(65) + "/", "/@x/y/", "/make/nope/", "/"]) {
    assert.deepEqual(route(p), { kind: "not_found" }, p);
  }
});
