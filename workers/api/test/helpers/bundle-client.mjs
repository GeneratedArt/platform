// Bundle client TypeScript modules for node tests (REL-206/REL-208).
// Same approach as signals.core.test.mjs: esbuild to a temp ESM file, then import it.
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** `modules` maps an export list to a path under workers/api, e.g. { "client/import/csv": ["CsvParser"] }. */
export async function bundleClient(modules) {
  const tmp = mkdtempSync(join(tmpdir(), "ga-client-"));
  const entry = join(tmp, "entry.ts");
  writeFileSync(entry, Object.entries(modules).map(([p, names]) => `export { ${names.join(", ")} } from ${JSON.stringify(join(apiDir, p))};`).join("\n"));
  const outfile = join(tmp, "bundle.mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", target: "es2022", outfile, logLevel: "silent" });
  return import(pathToFileURL(outfile).href);
}
