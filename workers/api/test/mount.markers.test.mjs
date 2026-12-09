// REL-607b (#98): ga-mount.js reads the marker that replaced each inline
// mount script. Pure helpers, with fake elements.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../client/mount.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const m = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

function el(data = {}, attrs = {}) {
  const classes = new Set(["d-none"]);
  return {
    dataset: data,
    hasAttribute: (n) => n in attrs,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), has: (c) => classes.has(c) },
    children: null,
    replaceChildren(...k) { this.children = k; },
  };
}
function doc(byId) {
  return { getElementById: (id) => byId[id] ?? null, createElement: () => ({ className: "", textContent: "" }) };
}

test("a plain marker mounts its target as rootEl with the API base", () => {
  const root = el();
  const marker = el({ gaMount: "GAExplore", gaMountTarget: "ga-explore-root" });
  const d = doc({ "ga-explore-root": root });
  const spec = m.readMountSpec(marker);
  assert.deepEqual(spec, { global: "GAExplore", fn: "mount", rootKey: "rootEl", target: "ga-explore-root" });
  const opts = m.buildOptions(spec, m.resolveRoot(spec, marker, d), d, "", "https://api.example");
  assert.deepEqual(Object.keys(opts).sort(), ["apiBase", "rootEl"]);
  assert.equal(opts.rootEl, root);
  assert.equal(opts.apiBase, "https://api.example");
});

test("fn, mode, root key and signedOutEl", () => {
  const form = el(), so = el();
  const spec = m.readMountSpec(el({ gaMount: "GAProfileEditor", gaMountTarget: "f", gaMountRootKey: "formEl", gaMountSignedOutEl: "so", gaMountMode: "x", gaMountFn: "mountList" }));
  const d = doc({ f: form, so });
  const opts = m.buildOptions(spec, m.resolveRoot(spec, null, d), d, "", "/api");
  assert.equal(spec.fn, "mountList");
  assert.equal(opts.formEl, form);
  assert.equal(opts.signedOutEl, so);
  assert.equal(opts.mode, "x");
  assert.equal(opts.rootEl, undefined);
});

test("signed-out: onUnauthenticated hides the root and shows the block", () => {
  const root = el(), so = el();
  root.classList.remove("d-none");
  const spec = m.readMountSpec(el({ gaMount: "GAWallet", gaMountTarget: "r", gaMountSignedOut: "so" }));
  const d = doc({ r: root, so });
  m.buildOptions(spec, m.resolveRoot(spec, null, d), d, "", "/api").onUnauthenticated();
  assert.ok(root.classList.has("d-none"));
  assert.ok(!so.classList.has("d-none"));
});

test("root none + query int (studio) and an unauth message as text, not HTML", () => {
  const so = el();
  const spec = m.readMountSpec(el({ gaMount: "GAStudio", gaMountRoot: "none", gaMountSignedOut: "so", gaMountQueryInt: "projectId:project" }));
  const d = doc({ so });
  const opts = m.buildOptions(spec, m.resolveRoot(spec, null, d), d, "?project=42", "/api");
  assert.equal(opts.projectId, 42);
  assert.equal("rootEl" in opts, false);
  opts.onUnauthenticated();
  assert.ok(!so.classList.has("d-none"));
  assert.equal(m.buildOptions(spec, null, d, "?project=<x>", "/api").projectId, 0);

  const root = el();
  const s2 = m.readMountSpec(el({ gaMount: "GADatasets", gaMountTarget: "r", gaMountUnauthMessage: "<b>nope</b>" }));
  m.buildOptions(s2, root, doc({ r: root }), "", "/api").onUnauthenticated();
  assert.equal(root.children[0].textContent, "<b>nope</b>");
});

test("only GA* identifiers are honoured", () => {
  for (const bad of ["fetch", "GAX.y", "GA[0]", "", "constructor"]) assert.equal(m.readMountSpec(el({ gaMount: bad })), null, bad);
  assert.equal(m.readMountSpec(el({ gaMount: "GAX", gaMountFn: "a.b" })), null);
});

test("redirects: same-site paths only, query kept when asked", () => {
  assert.equal(m.redirectTarget(el({ gaRedirect: "/models/#mine" }), "?a=1"), "/models/#mine");
  assert.equal(m.redirectTarget(el({ gaRedirect: "/models/?new=1" }, { "data-ga-redirect-keep-query": "" }), "?a=1&b=2"), "/models/?new=1&a=1&b=2");
  assert.equal(m.redirectTarget(el({ gaRedirect: "/models/?new=1" }, { "data-ga-redirect-keep-query": "" }), ""), "/models/?new=1");
  for (const bad of ["//evil.example/", "https://evil.example/", "javascript:alert(1)"]) assert.equal(m.redirectTarget(el({ gaRedirect: bad }), ""), null, bad);
});
