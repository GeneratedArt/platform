// REL-104 (#88) acceptance: @simplewebauthn/server runs in the workerd
// runtime. Bundles a tiny Worker that imports the library, runs it in
// workerd through wrangler's local dev server, and posts one synthetic registration and one
// assertion. Skips with a reason if wrangler is not installed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { apiDir } from "../helpers/d1.mjs";
import { newAuthenticator } from "../helpers/webauthn.mjs";

let unstable_dev = null;
try {
  ({ unstable_dev } = createRequire(import.meta.url)(join(apiDir, "node_modules", "wrangler")));
} catch {}

test("@simplewebauthn/server verifies a registration and an assertion inside workerd", { skip: unstable_dev ? false : "wrangler not installed", timeout: 120_000 }, async () => {
  const out = join(mkdtempSync(join(tmpdir(), "ga-pk-workerd-")), "worker.mjs");
  await build({ entryPoints: [join(apiDir, "test/workerd/passkey-entry.ts")], bundle: true, format: "esm", platform: "browser", target: "es2022", conditions: ["worker", "browser"], outfile: out, logLevel: "silent" });
  const auth = await newAuthenticator();
  const registrationChallenge = Buffer.from("synthetic-registration-challenge-01").toString("base64url");
  const authenticationChallenge = Buffer.from("synthetic-authentication-challenge-1").toString("base64url");
  const fixture = {
    registrationChallenge,
    registration: await auth.create({ challenge: registrationChallenge, user: { id: "dXNlcg" } }),
    authenticationChallenge,
    authentication: await auth.get({ challenge: authenticationChallenge }),
  };
  // wrangler's own Miniflare starts workerd locally; no network, no account.
  const worker = await unstable_dev(out, {
    config: join(apiDir, "test/workerd/wrangler.passkey.toml"),
    local: true,
    logLevel: "error",
    experimental: { disableExperimentalWarning: true, testMode: true },
  });
  try {
    const res = await worker.fetch("/", { method: "POST", body: JSON.stringify(fixture) });
    const j = await res.json();
    assert.deepEqual(j, { registration: true, authentication: true, newCounter: 1 });
  } finally {
    await worker.stop();
  }
});
