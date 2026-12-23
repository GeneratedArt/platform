#!/usr/bin/env node
// Delete again what a restore of the consumer database brought back
// (REL-605, GeneratedArt/platform#80). Reads ops/deletion-ledger/ in the
// consumer bucket and applies each entry through the REL-309 (#77) module
// (src/account/replay.ts).
//
//   node scripts/replay_deletion_ledger.mjs --env staging --after <ISO restore point> [--execute]
//   node scripts/replay_deletion_ledger.mjs --env local --persist-to DIR --after <ISO> [--execute]
//
// Dry run unless --execute. Refuses production: who may run a production
// restore is an open owner decision on #80. It never cancels or refunds an
// order; it lists the orders an operator has to look at, and the kept pieces
// whose recipe is gone. Prints ids and
// counts only. Exit 0: nothing left to do. 1: something is still present or
// an order or a piece needs a look. 2: refused.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The CONSUMER_DB and CONSUMER_BUCKET blocks of one environment. */
export function consumerBindings(toml, env) {
  const prefix = env === "local" ? "" : `env.${env}.`;
  const pick = (table, binding) => {
    for (const b of toml.split(/^(?=\[)/m)) {
      const lines = b.split("\n");
      if (lines[0].trim() !== `[[${prefix}${table}]]`) continue;
      const kv = Object.fromEntries(lines.slice(1).flatMap((l) => { const m = /^\s*([a-z_]+)\s*=\s*"([^"]*)"/.exec(l); return m ? [[m[1], m[2]]] : []; }));
      if (kv.binding === binding) return kv;
    }
    return null;
  };
  return { db: pick("d1_databases", "CONSUMER_DB"), bucket: pick("r2_buckets", "CONSUMER_BUCKET") };
}

/** Refusals, or null. */
export function refusal({ env, after, persist, bindings, now = Date.now() }) {
  if (env !== "staging" && env !== "local") return `refuses --env '${env ?? "<none>"}'; staging or local only (a production restore needs the owner decision on #80)`;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(after ?? "") || Number.isNaN(Date.parse(after))) return "--after <ISO timestamp in UTC, ending in Z> is required: the restore point";
  if (Date.parse(after) > now) return "--after is in the future";
  if (env === "local" && !persist) return "--env local needs --persist-to DIR";
  if (!bindings.db || !bindings.bucket) return `CONSUMER_DB or CONSUMER_BUCKET is not bound for ${env}`;
  if (env === "staging" && /^staging-pending-/.test(bindings.db.database_id)) return "the staging D1 id is still a placeholder (staging-pending-*); create staging first (#23)";
  return null;
}

async function loadReplay(dir) {
  const { build } = await import("esbuild");
  const outfile = join(dir, "replay.mjs");
  await build({
    entryPoints: [join(api, "src/account/replay.ts")],
    bundle: true, format: "esm", platform: "node", target: "node20", outfile, logLevel: "error",
    plugins: [{
      name: "workers-runtime",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, (a) => ({ path: a.path, namespace: "cf" }));
        b.onLoad({ filter: /.*/, namespace: "cf" }, () => ({ contents: "export class WorkflowEntrypoint {}", loader: "js" }));
      },
    }],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}

async function main(argv) {
  const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const env = arg("--env");
  const after = arg("--after");
  const persist = arg("--persist-to");
  const execute = argv.includes("--execute");
  const bindings = consumerBindings(readFileSync(join(api, "wrangler.toml"), "utf8"), env ?? "");
  const no = refusal({ env, after, persist, bindings });
  if (no) {
    console.error(`replay_deletion_ledger: ${no}`);
    return 2;
  }
  const dir = mkdtempSync(join(tmpdir(), "ga-replay-"));
  let proxy;
  try {
    // Only the two bindings the replay needs: no payment, supplier or mail secret is loaded.
    const remote = env === "staging" ? { remote: true } : {};
    writeFileSync(join(dir, "wrangler.json"), JSON.stringify({
      name: "deletion-replay", compatibility_date: "2026-04-01",
      d1_databases: [{ ...bindings.db, migrations_dir: undefined, ...remote }],
      r2_buckets: [{ ...bindings.bucket, ...remote }],
    }));
    const { getPlatformProxy } = await import("wrangler");
    proxy = await getPlatformProxy({ configPath: join(dir, "wrangler.json"), persist: persist ? { path: join(resolve(persist), "v3") } : false, ...(env === "staging" ? { remoteBindings: true } : {}) });
    const { replayDeletionLedger } = await loadReplay(dir);
    const r = await replayDeletionLedger({ ...proxy.env, ENVIRONMENT: env }, { after: Math.floor(Date.parse(after) / 1000), execute });
    console.log(JSON.stringify(r, null, 2));
    const found = Object.values(r.found).reduce((a, b) => a + b, 0);
    if (r.orders_to_review.length) console.log(`${r.orders_to_review.length} order(s) of deleted accounts are not finished. Compare each with the payment provider and the supplier before the sweeper runs.`);
    if (r.pieces_without_recipe.length) console.log(`${r.pieces_without_recipe.length} kept piece(s) have no recipe object: most likely deleted by their owner after the restore point.`);
    console.log(execute ? (r.remaining.length ? "replay: INCOMPLETE" : "replay: OK (nothing in the ledger is still present)") : `dry run: ${found} of ${r.entries} deleted subject(s) are back; add --execute to delete them again`);
    return (execute ? r.remaining.length : found) || r.orders_to_review.length || r.pieces_without_recipe.length ? 1 : 0;
  } finally {
    await proxy?.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`replay_deletion_ledger: failed: ${e.message}`);
      process.exit(1);
    },
  );
}
