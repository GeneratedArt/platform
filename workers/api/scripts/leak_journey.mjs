#!/usr/bin/env node
// Sentinel journeys for the leak scan (REL-510a, GeneratedArt/platform#40).
// Sends requests that carry the synthetic sentinels to a running Worker
// (local wrangler dev in CI, staging for REL-510b #82) and appends each
// response body to <dir>/responses.jsonl. Later issues add a step for every
// output they register in test/leak/registry.mjs.
//
//   BASE=http://127.0.0.1:8787 ORIGIN=http://localhost:5000 node scripts/leak_journey.mjs <captureDir>

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_LABEL, SAMPLE_VALUE, WINDOW_START, RECIPE_FRAGMENT } from "../test/leak/sentinels.mjs";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const ORIGIN = process.env.ORIGIN || "http://localhost:5000";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE) && BASE !== "https://api.staging.generatedart.com") {
  console.error("leak_journey: BASE must be local or a staging host");
  process.exit(2);
}
const dir = resolve(process.argv[2] || "leak-captures");
mkdirSync(dir, { recursive: true });
const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const series = readFileSync(join(pkgDir, "test", "fixtures", "leak", "sentinel_series.json"), "utf8");

export const STEPS = [
  { issue: "#40", name: "unmatched route carrying the device label", method: "GET", path: `/v1/nope/${DEVICE_LABEL}` },
  { issue: "#40", name: "search query carrying the device label", method: "GET", path: `/v1/search?q=${DEVICE_LABEL}` },
  {
    issue: "#40",
    name: "consumer-page client error with sentinels in message, stack and page",
    method: "POST",
    path: "/v1/internal/client-error",
    body: {
      message: `render failed at ${SAMPLE_VALUE} on ${DEVICE_LABEL}`,
      stack: `Error: window ${WINDOW_START}\n    at draw (https://generatedart.com/assets/js/ga-make.js:1:2345)`,
      page: `/make/?t=${WINDOW_START}`,
    },
    expect: 200,
  },
  {
    issue: "#40",
    name: "consumer-page client error with sentinels in name, frames and page id",
    method: "POST",
    path: "/v1/internal/client-error",
    body: { name: DEVICE_LABEL, frames: [`${DEVICE_LABEL}:1:1`, `ga-make.js:${WINDOW_START}:1`, "ga-make.js:1:2345"], page: DEVICE_LABEL },
    expect: 200,
  },
  { issue: "#40", name: "unauthenticated dataset upload carrying a sentinel series", method: "POST", path: "/v1/datasets", body: JSON.parse(series) },
  { issue: "#40", name: "unauthenticated project create carrying a recipe fragment", method: "POST", path: "/v1/projects", body: { title: "leak probe", points: RECIPE_FRAGMENT } },
  // REL-604a (#41): one valid browser event reaches the (mock) sink; events
  // carrying sentinels are rejected before it.
  { issue: "#41", name: "browser event, valid", method: "POST", path: "/v1/events", body: { event: "entry_path_chosen", props: { path: "import" } }, expect: 204 },
  { issue: "#41", name: "browser event with the window epoch as an extra property", method: "POST", path: "/v1/events", body: { event: "entry_path_chosen", props: { path: "import", t: WINDOW_START } }, expect: 400 },
  { issue: "#41", name: "browser event with the device label as a value", method: "POST", path: "/v1/events", body: { event: "entry_path_chosen", props: { path: DEVICE_LABEL } }, expect: 400 },
  { issue: "#41", name: "server-only event from the browser", method: "POST", path: "/v1/events", body: { event: "payment_result", props: { result: "paid" } }, expect: 400 },
];

let mismatches = 0;
for (const s of STEPS) {
  const res = await fetch(BASE + s.path, {
    method: s.method,
    headers: { Origin: ORIGIN, ...(s.body ? { "Content-Type": "application/json" } : {}) },
    body: s.body ? JSON.stringify(s.body) : undefined,
  });
  const text = await res.text();
  appendFileSync(join(dir, "responses.jsonl"), JSON.stringify({ step: s.name, status: res.status, body: text.slice(0, 2000) }) + "\n");
  const bad = s.expect !== undefined && res.status !== s.expect;
  if (bad) mismatches++;
  console.log(`${res.status}  ${s.issue}  ${s.name}${bad ? `  (expected ${s.expect})` : ""}`);
}
if (mismatches) {
  console.error(`leak_journey: ${mismatches} step(s) returned an unexpected status`);
  process.exit(1);
}
