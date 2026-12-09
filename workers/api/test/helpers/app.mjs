// Bundles the real Worker entry (src/index.ts) for node so consumer tests
// hit the same router, middleware order and CORS block as production.
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { apiDir } from "./d1.mjs";

const stubVendorPlugin = {
  name: "stub-vendor",
  setup(b) {
    b.onResolve({ filter: /(^|\/)(p5|three)\.min\.js$/ }, (args) => ({ path: args.path, namespace: "stub-vendor" }));
    b.onLoad({ filter: /.*/, namespace: "stub-vendor" }, () => ({ contents: `export default "";`, loader: "js" }));
    // Workers runtime module (Workflows, REL-605 #80): a minimal base class for node.
    b.onResolve({ filter: /^cloudflare:workers$/ }, (args) => ({ path: args.path, namespace: "stub-cf" }));
    b.onLoad({ filter: /.*/, namespace: "stub-cf" }, () => ({
      contents: `export class WorkflowEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }`,
      loader: "js",
    }));
  },
};

let cached;
export async function loadWorker() {
  if (cached) return cached;
  const tmp = mkdtempSync(join(tmpdir(), "ga-worker-"));
  const outfile = join(tmp, "worker.mjs");
  await build({
    entryPoints: [join(apiDir, "src", "index.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile,
    plugins: [stubVendorPlugin],
    logLevel: "silent",
    // Some dependencies (siwe → ethers shims) call require() for node
    // built-ins; give the ESM bundle a real require.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  cached = (await import(pathToFileURL(outfile).href)).default;
  return cached;
}

// Bundles a single source module (and its imports) for unit tests.
export async function loadModule(relPath, name) {
  const tmp = mkdtempSync(join(tmpdir(), `ga-${name}-`));
  const outfile = join(tmp, `${name}.mjs`);
  await build({
    entryPoints: [join(apiDir, relPath)],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile,
    plugins: [stubVendorPlugin],
    logLevel: "silent",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}

export const ORIGIN = "https://generatedart.com";

export function makeCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(Promise.resolve(p).catch(() => {}));
    },
    passThroughOnException() {},
    async flush() {
      await Promise.all(pending.splice(0));
    },
  };
}

// Small fetch helper: `call(env, 'GET', '/v1/session', {cookie, origin, body})`.
export function caller(worker, env) {
  const ctx = makeCtx();
  async function call(method, path, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (opts.origin !== null) headers.set("Origin", opts.origin ?? ORIGIN);
    if (opts.cookie) headers.set("Cookie", opts.cookie);
    let body;
    if (opts.body !== undefined) {
      body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
      if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
      headers.set("Content-Length", String(new TextEncoder().encode(body).length));
    }
    if (opts.ip) headers.set("cf-connecting-ip", opts.ip);
    const req = new Request("https://api.generatedart.com" + path, { method, headers, body });
    const res = await worker.fetch(req, env, ctx);
    await ctx.flush();
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    return { status: res.status, json, text, headers: res.headers, setCookies };
  }
  call.ctx = ctx;
  return call;
}

export function consumerCookieFrom(setCookies) {
  for (const sc of setCookies) {
    const m = /^__Host-ga_c=([^;]*)/.exec(sc);
    if (m) return m[1];
  }
  return null;
}
