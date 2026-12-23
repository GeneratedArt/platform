#!/usr/bin/env node
// Compares the Worker's /v1/ route table with the route list in
// docs/release/leak-scan-register.md (REL-510b #82, gate G5).
//
//   node scripts/leak_routes.mjs          exit 1 on a difference
//   node scripts/leak_routes.mjs --list   print the route table
//
// The table is read from the built router (src/index.ts and every sub-router
// it mounts), not from the source text, so a route registered over several
// lines or in another file is seen. Nothing is called and no network is used.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTER = resolve(apiDir, "..", "..", "docs/release/leak-scan-register.md");
const HEADING = "## Routes";

/** "METHOD /v1/path" for every handler; middleware (method ALL) is left out. */
export function routeTable(app) {
  return [...new Set(app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/v1/")).map((r) => `${r.method} ${r.path}`))].sort();
}

export async function loadApp() {
  const { build } = await import("esbuild");
  const entry = join(apiDir, "src", "index.ts");
  const tmp = mkdtempSync(join(tmpdir(), "ga-routes-"));
  const outfile = join(tmp, "app.mjs");
  const plugin = {
    name: "route-table",
    setup(b) {
      // The router is a private const of the entry; export it from this bundle only.
      b.onLoad({ filter: /[\\/]src[\\/]index\.ts$/ }, (a) =>
        a.path === entry ? { contents: `${readFileSync(entry, "utf8")}\nexport { app as __app };`, loader: "ts" } : undefined);
      b.onLoad({ filter: /[\\/]vendor[\\/].*\.min\.js$/ }, () => ({ contents: `export default "";`, loader: "js" }));
      b.onResolve({ filter: /^cloudflare:workers$/ }, (a) => ({ path: a.path, namespace: "stub-cf" }));
      b.onLoad({ filter: /.*/, namespace: "stub-cf" }, () => ({ contents: "export class WorkflowEntrypoint {}", loader: "js" }));
    },
  };
  try {
    await build({
      entryPoints: [entry], bundle: true, format: "esm", platform: "node", target: "node20", outfile, plugins: [plugin], logLevel: "silent",
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    });
    return (await import(pathToFileURL(outfile).href)).__app;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The rows of the "Routes" section: | `METHOD /v1/path` | surfaces | , plus
 * the row numbers the surface table above it defines.
 */
export function parseRegister(md) {
  const at = md.indexOf(`\n${HEADING}\n`);
  if (at < 0) throw new Error(`no "${HEADING}" section in the register`);
  const surfaces = new Set([...md.slice(0, at).matchAll(/^\|\s*(\d+[a-z]?)\s*\|/gm)].map((m) => m[1]));
  const body = md.slice(at + HEADING.length + 2);
  const end = body.search(/^## /m);
  const rows = [...(end < 0 ? body : body.slice(0, end)).matchAll(/^\|\s*`([A-Z]+ \/v1\/[^`]*)`\s*\|([^|\n]*)\|\s*$/gm)].map((m) => ({ route: m[1], surfaces: m[2].split(",").map((s) => s.trim()).filter(Boolean) }));
  return { surfaces, rows };
}

export function diffRegister(routes, { surfaces, rows }) {
  const problems = [];
  const listed = new Set();
  for (const r of rows) {
    if (listed.has(r.route)) problems.push(`listed twice: ${r.route}`);
    listed.add(r.route);
    if (!r.surfaces.length) problems.push(`no surface named: ${r.route}`);
    for (const s of r.surfaces) if (!surfaces.has(s)) problems.push(`unknown surface ${s}: ${r.route}`);
  }
  const have = new Set(routes);
  for (const r of routes) if (!listed.has(r)) problems.push(`not in the register: ${r}`);
  for (const r of listed) if (!have.has(r)) problems.push(`in the register, not in the Worker: ${r}`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const routes = routeTable(await loadApp());
  if (process.argv.includes("--list")) console.log(routes.join("\n"));
  else {
    const problems = diffRegister(routes, parseRegister(readFileSync(REGISTER, "utf8")));
    for (const p of problems) console.log(p);
    console.log(`leak routes: ${routes.length} routes, ${problems.length} problem(s)`);
    process.exitCode = problems.length ? 1 : 0;
  }
}
