// Every installed copy of `ws` must be patched against the open advisories,
// and the parent-scoped overrides must not outlive their reason.
//
// Advisories (patched range in brackets):
//   GHSA-58qx-3vcg-4xpx uninitialized memory disclosure       [>=8.20.1]
//   GHSA-96hv-2xvq-fx4p memory exhaustion from tiny fragments [>=8.21.0]
//   GHSA-37g9-w4hg-h9qr memory exhaustion via automatic pongs [>=8.23.0]
//
// Two parents pin an unpatched ws exactly, so package.json overrides ws
// under those two parents and nowhere else:
// - ethers: siwe@2 pulls in ethers@6 as a peer. ethers@6.16.0 pins ws 8.17.1,
//   and 6.17.0 pins 8.21.0, which is still below 8.23.0. No ethers release
//   reaches a patched ws.
// - viem: 2.48.8 pins ws 8.18.3. 2.58.10 is the first release that pins
//   8.23.1, but upgrading grows ga-auth/ga-mint/ga-wallet by 15-47% gzip,
//   past the perf budget. That upgrade needs its own perf-budget review.
// Removal condition: drop `overrides.<parent>.ws` once the resolved parent
// declares ws >= 8.23.0 itself, or once the parent is no longer installed.
// The last test below fails at that point, so an override cannot linger.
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

const OVERRIDDEN = ["ethers", "viem"];

test("ws overrides are scoped to the pinning parents and pin a patched version", () => {
  assert.deepEqual(Object.keys(pkg.overrides ?? {}).sort(), OVERRIDDEN);
  for (const parent of OVERRIDDEN) {
    assert.deepEqual(Object.keys(pkg.overrides[parent]), ["ws"], parent);
    assert.ok(atLeast(pkg.overrides[parent].ws.replace(/^[^\d]*/, ""), PATCHED), parent);
  }
});

for (const parent of OVERRIDDEN) {
  test(`override still needed: resolved ${parent} itself declares an unpatched ws`, () => {
    const entry = lock.packages[`node_modules/${parent}`];
    assert.ok(entry, `${parent} is no longer installed: remove overrides.${parent}`);
    const declared = entry.dependencies?.ws;
    assert.ok(declared, `${parent} no longer depends on ws: remove overrides.${parent}.ws`);
    const exact = /^\d+\.\d+\.\d+$/.test(declared);
    assert.ok(
      !(exact && atLeast(declared, PATCHED)),
      `${parent} now declares ws ${declared}: remove overrides.${parent}.ws`,
    );
  });
}
