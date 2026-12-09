// Leak-scan sentinels (REL-510a, GeneratedArt/platform#40).
//
// Synthetic marker values planted in fixtures and journeys. If any of them
// shows up in a log line, an outbound call, a database dump, an R2 listing,
// a mail, an analytics datapoint, a URL or a file name, something leaked.
// Nothing here is recorded data: every value is a constant or comes from a
// fixed seed.
//
//   node test/leak/sentinels.mjs <fixture-name>   # print a fixture to stdout
//   node test/leak/sentinels.mjs --write          # rewrite test/fixtures/leak/*

import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

// Required by this issue.
export const SAMPLE_VALUE = 987.654321;
export const RECIPE_FRAGMENT = [4660, 22136, 39612, 57072, 4097, 8194, 16388, 32776]; // 0x1234 0x5678 0x9abc 0xdef0 0x1001 0x2002 0x4004 0x8008
export const WINDOW_START = 1234567890; // 2009-02-13T23:31:30Z
export const DEVICE_LABEL = "ZZ-SENTINEL-WATCH-7Q";
export const PROVIDER_LABEL = "zz-sentinel-provider";

// Reserved for later issues; scanned once an issue registers an output that
// could carry them (REL-303 #45, REL-103 #43, REL-402 #57, REL-203 #70, REL-405 #65).
export const RESERVED = {
  email: "leak.sentinel@example.com",
  postal_line: "1 Sentinel Canary Way",
  token_prefix: "tok_SENTINEL_",
  kept_number: "GA-SENTINEL-KEPT-0001",
};

export const SEED = 0x5e17e1;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A heart-rate-like series starting at WINDOW_START with SAMPLE_VALUE at
// fixed positions (every 97th sample) and the device label on the envelope.
export function sentinelSeries({ seed = SEED, count = 480, intervalS = 60 } = {}) {
  const rand = mulberry32(seed);
  const t = [];
  const v = [];
  for (let i = 0; i < count; i++) {
    t.push(WINDOW_START + i * intervalS);
    v.push(i % 97 === 13 ? SAMPLE_VALUE : Math.round((58 + 6 * Math.sin(i / 40) + rand() * 4) * 10) / 10);
  }
  return {
    schema_version: 1,
    shape: "timeseries",
    kind: "heart_rate",
    source_class: "import",
    device: DEVICE_LABEL,
    provider: PROVIDER_LABEL,
    time: { utc_offset_s: 0 },
    t,
    v,
  };
}

// A recipe-shaped array of 600 16-bit points with RECIPE_FRAGMENT at index 200.
export function sentinelRecipe({ seed = SEED } = {}) {
  const rand = mulberry32(seed ^ 0xa5a5);
  const points = [];
  for (let i = 0; i < 600; i++) points.push(Math.floor(rand() * 65536));
  points.splice(200, RECIPE_FRAGMENT.length, ...RECIPE_FRAGMENT);
  return { recipe_version: 1, points };
}

export function sentinelCsv() {
  const s = sentinelSeries({ count: 60 });
  const rows = ["timestamp,value,device"];
  s.t.forEach((t, i) => rows.push(`${new Date(t * 1000).toISOString()},${s.v[i]},"${DEVICE_LABEL}"`));
  return rows.join("\n") + "\n";
}

export const FIXTURES = {
  "sentinel_series.json": () => JSON.stringify(sentinelSeries(), null, 1) + "\n",
  "sentinel_recipe.json": () => JSON.stringify(sentinelRecipe()) + "\n",
  "sentinel_import.csv": () => sentinelCsv(),
};

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = resolve(here, "..", "fixtures", "leak");

export function writeFixtures(dir = FIXTURE_DIR) {
  mkdirSync(dir, { recursive: true });
  const manifest = [];
  for (const [file, gen] of Object.entries(FIXTURES)) {
    const text = gen();
    writeFileSync(join(dir, file), text);
    manifest.push({
      file,
      generator: "workers/api/test/leak/sentinels.mjs",
      seed: SEED,
      sha256: createHash("sha256").update(text).digest("hex"),
      synthetic: true,
      regenerate: "workers/api/test/leak/sentinels.mjs",
      args: [file],
    });
  }
  writeFileSync(join(dir, "MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg === "--write") writeFixtures();
  else if (FIXTURES[arg]) process.stdout.write(FIXTURES[arg]());
  else {
    console.error(`usage: sentinels.mjs --write | ${Object.keys(FIXTURES).join(" | ")}`);
    process.exit(2);
  }
}
