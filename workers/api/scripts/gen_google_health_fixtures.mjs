#!/usr/bin/env node
// REL-204 (#71): hand-built Google Health v4 responses for the browser adapter tests.
// Every number comes from the seeded synthetic generator (test/fixtures/signals/generate.mjs,
// mulberry32 with fixed seeds). Shapes follow test/fixtures/google-health/discovery-v4.subset.json;
// test/connect.google.test.mjs validates every file against it and checks this script
// reproduces them byte for byte.
//
// Usage: node scripts/gen_google_health_fixtures.mjs [--check | --print <file>]
// --print writes one fixture to stdout (scripts/check_fixtures.mjs regenerates through it).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mulberry32 } from "../test/fixtures/signals/generate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..", "test", "fixtures", "google-health");

// Fixed synthetic dates around the 2027 European DST change (28 March, +01:00 → +02:00).
const iso = (t) => new Date(t * 1000).toISOString().replace(".000Z", "Z");
const off = (s) => `${s}s`;
const civil = (t, o) => {
  const d = new Date((t + o) * 1000);
  return { date: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }, time: { hours: d.getUTCHours(), minutes: d.getUTCMinutes(), seconds: d.getUTCSeconds() } };
};
const session = (start, end, o1, o2 = o1) => ({ startTime: iso(start), endTime: iso(end), startUtcOffset: off(o1), endUtcOffset: off(o2), civilStartTime: civil(start, o1), civilEndTime: civil(end, o2) });

const DAY = 86400;
const base = Date.UTC(2027, 2, 20, 22, 0, 0) / 1000; // 2027-03-20 23:00 at +01:00

function stagesFor(start, end, kind, seed, offsetAt) {
  const r = mulberry32(seed);
  const states = kind === "CLASSIC" ? ["ASLEEP", "RESTLESS", "AWAKE"] : ["LIGHT", "DEEP", "REM", "AWAKE"];
  const out = [];
  let t = start;
  while (t < end) {
    const len = Math.min(end - t, 600 + Math.floor(r() * 2400));
    const type = states[Math.floor(r() * (kind === "CLASSIC" ? 3 : 4))];
    out.push({ type, startTime: iso(t), endTime: iso(t + len), startUtcOffset: off(offsetAt(t)), endUtcOffset: off(offsetAt(t + len)) });
    t += len;
  }
  return out;
}

function sleepPoint(i, start, end, type, { status = "SUCCEEDED", o1 = 3600, o2 = 3600, changeAt = null, seed = 10 + i } = {}) {
  const offsetAt = (t) => (changeAt !== null && t >= changeAt ? o2 : o1);
  return {
    name: `users/me/dataTypes/sleep/dataPoints/synthetic-sleep-${i}`,
    sleep: {
      interval: session(start, end, o1, o2),
      type,
      stages: stagesFor(start, end, type, seed, offsetAt),
      metadata: { stagesStatus: status, processed: true, mainSleep: true, nap: false, manuallyEdited: false },
    },
  };
}

const nights = [
  // newest first, as the API returns them
  sleepPoint(4, base + 7 * DAY, base + 7 * DAY + 7.5 * 3600, "STAGES", { o1: 3600, o2: 7200, changeAt: Date.UTC(2027, 2, 28, 1, 0, 0) / 1000 }), // crosses the DST change
  sleepPoint(3, base + 2 * DAY, base + 2 * DAY + 6 * 3600, "STAGES", { status: "REJECTED_COVERAGE" }),
  sleepPoint(2, base + 1 * DAY, base + 1 * DAY + 7 * 3600, "CLASSIC"),
  sleepPoint(1, base, base + 8 * 3600, "STAGES"),
];
const exercises = [
  { name: "users/me/dataTypes/exercise/dataPoints/synthetic-exercise-2", exercise: { interval: session(base + 2 * DAY + 10 * 3600, base + 2 * DAY + 10 * 3600 + 45 * 60, 3600), exerciseType: "RUNNING", displayName: "Running", exerciseMetadata: { hasGps: true } } },
  { name: "users/me/dataTypes/exercise/dataPoints/synthetic-exercise-1", exercise: { interval: session(base + 18 * 3600, base + 18 * 3600 + 30 * 60, 3600), exerciseType: "STRENGTH_TRAINING", displayName: "Strength training" } },
];

/** Roll-up of heart rate over [start, end) in `win`-second windows, with a gap; returned in two pages, newest first, overlapping by one window. */
function rollups(start, end, win, seed, base_bpm, gap) {
  const r = mulberry32(seed);
  const all = [];
  for (let t = start; t < end; t += win) {
    const inGap = gap && t >= gap[0] && t < gap[1];
    const avg = Math.round((base_bpm + 10 * Math.sin((t - start) / 1800) + r() * 4) * 10) / 10;
    all.push(inGap ? { startTime: iso(t), endTime: iso(Math.min(end, t + win)) } : { startTime: iso(t), endTime: iso(Math.min(end, t + win)), heartRate: { beatsPerMinuteAvg: avg, beatsPerMinuteMin: Math.floor(avg - 3), beatsPerMinuteMax: Math.ceil(avg + 3) } });
  }
  all.reverse();
  const half = Math.floor(all.length / 2);
  return [{ rollupDataPoints: all.slice(0, half + 1), nextPageToken: "synthetic-page-2" }, { rollupDataPoints: all.slice(half) }];
}

const n1 = nights[3].sleep.interval;
const [p1, p2] = rollups(Date.parse(n1.startTime) / 1000, Date.parse(n1.endTime) / 1000, 120, 31, 56, [Date.parse(n1.startTime) / 1000 + 3 * 3600, Date.parse(n1.startTime) / 1000 + 3.5 * 3600]);
const e1 = exercises[1].exercise.interval;
const workout = rollups(Date.parse(e1.startTime) / 1000, Date.parse(e1.endTime) / 1000, 15, 32, 128, null);
const n4 = nights[0].sleep.interval;
const [d1, d2] = rollups(Date.parse(n4.startTime) / 1000, Date.parse(n4.endTime) / 1000, 120, 33, 58, null);

const files = {
  "sleep-list.json": { dataPoints: nights },
  "exercise-list.json": { dataPoints: exercises },
  "hr-rollup-night1-page1.json": p1,
  "hr-rollup-night1-page2.json": p2,
  "hr-rollup-workout1.json": { rollupDataPoints: [...workout[0].rollupDataPoints, ...workout[1].rollupDataPoints.slice(1)] },
  "hr-rollup-dst-page1.json": d1,
  "hr-rollup-dst-page2.json": d2,
  "error-401.json": { error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" } },
  "error-400-not-linked.json": { error: { code: 400, message: "The account is not linked to a device.", status: "FAILED_PRECONDITION" } },
  "error-403.json": { error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED" } },
  "error-429.json": { error: { code: 429, message: "Quota exceeded.", status: "RESOURCE_EXHAUSTED" } },
};

// Roll-ups: one element per line; everything else indented.
const render = (name, body) => (name.startsWith("hr-rollup") ? JSON.stringify(body).replace(/\},\{"startTime"/g, '},\n{"startTime"') + "\n" : JSON.stringify(body, null, 2) + "\n");

const printAt = process.argv.indexOf("--print");
if (printAt > 0) {
  const name = process.argv[printAt + 1];
  if (!(name in files)) { console.error(`unknown fixture: ${name}`); process.exit(2); }
  process.stdout.write(render(name, files[name]));
  process.exit(0);
}

const check = process.argv.includes("--check");
let diff = 0;
for (const [name, body] of Object.entries(files)) {
  const text = render(name, body);
  const path = join(dir, name);
  if (check) {
    let cur = "";
    try { cur = readFileSync(path, "utf8"); } catch {}
    if (cur !== text) { console.error(`differs: ${name}`); diff++; }
  } else writeFileSync(path, text);
}
if (check) {
  const extra = readdirSync(dir).filter((f) => f !== "discovery-v4.subset.json" && f !== "MANIFEST.json" && !(f in files));
  if (extra.length) { console.error(`not generated: ${extra.join(", ")}`); diff++; }
  process.exit(diff ? 1 : 0);
}
console.log(`wrote ${Object.keys(files).length} fixtures to ${dir}`);
