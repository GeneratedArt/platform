// Every installed copy of `ws` must be patched against the open advisories,
// and the ethers-scoped override must not outlive its reason.
//
// Advisories (patched range in brackets):
//   GHSA-58qx-3vcg-4xpx uninitialized memory disclosure       [>=8.20.1]
//   GHSA-96hv-2xvq-fx4p memory exhaustion from tiny fragments [>=8.21.0]
//   GHSA-37g9-w4hg-h9qr memory exhaustion via automatic pongs [>=8.23.0]
//
// siwe@2 pulls ethers@6 in as a peer, and ethers@6.16.0 pins ws to exactly
// 8.17.1 (6.17.0 pins 8.21.0, still below 8.23.0). No supported ethers release
// reaches a patched ws, so package.json overrides ws under ethers only.
// Removal condition: drop `overrides.ethers.ws` once the ethers version
// resolved here declares ws >= 8.23.0 itself, or once siwe/ethers is gone.
// The last test below fails at that point so the override cannot linger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const here = new URL("../", import.meta.url);
const lock = JSON.parse(readFileSync(new URL("package-lock.json", here), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("package.json", here), "utf8"));

const PATCHED = [8, 23, 0];

function atLeast(version, floor) {
  const parts = version.split(/[.+-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== floor[i]) return parts[i] > floor[i];
  }
  return true;
}

const wsEntries = Object.entries(lock.packages).filter(
  ([path]) => path === "node_modules/ws" || path.endsWith("/node_modules/ws"),
);

test("lockfile has at least one ws entry to check", () => {
  assert.ok(wsEntries.length > 0);
});

test("every installed ws copy is >= 8.23.0", () => {
  for (const [path, entry] of wsEntries) {
    assert.ok(
      atLeast(entry.version, PATCHED),
      `${path} resolves ws@${entry.version}; needs >= ${PATCHED.join(".")}`,
    );
  }
});

test("the ws override is scoped to ethers and pins a patched version", () => {
  assert.deepEqual(Object.keys(pkg.overrides ?? {}), ["ethers"]);
  assert.deepEqual(Object.keys(pkg.overrides.ethers), ["ws"]);
  assert.ok(atLeast(pkg.overrides.ethers.ws.replace(/^[^\d]*/, ""), PATCHED));
});

test("override is still needed: resolved ethers itself declares an unpatched ws", () => {
  const ethers = lock.packages["node_modules/ethers"];
  assert.ok(ethers, "ethers is no longer installed: remove overrides.ethers");
  const declared = ethers.dependencies?.ws;
  assert.ok(declared, "ethers no longer depends on ws: remove overrides.ethers.ws");
  const exact = /^\d+\.\d+\.\d+$/.test(declared);
  assert.ok(
    !(exact && atLeast(declared, PATCHED)),
    `ethers now declares ws ${declared}: remove overrides.ethers.ws`,
  );
});
