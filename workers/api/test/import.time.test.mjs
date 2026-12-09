// REL-208 (#51): timestamp parsing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";

const { parseTimestamp, resolveWallTime, zoneOffsetAt } = await bundleClient({ "client/import/time": ["parseTimestamp", "resolveWallTime", "zoneOffsetAt"] });
const T = 1_767_571_200; // 2026-01-05T00:00:00Z

test("ISO with Z and with offsets", () => {
  assert.deepEqual(parseTimestamp("2026-01-05T00:00:00Z"), { t: T, offset_s: 0 });
  assert.deepEqual(parseTimestamp("2026-01-05T01:00:00+01:00"), { t: T, offset_s: 3600 });
  assert.deepEqual(parseTimestamp("2026-01-04T19:00:00-0500"), { t: T, offset_s: -18000 });
  assert.deepEqual(parseTimestamp("2026-01-05 01:00:00 +0100"), { t: T, offset_s: 3600 });
  assert.equal(parseTimestamp("2026-01-05T00:00:00.250Z").t, T + 0.25);
});

test("ISO without offset is kept as written with a null offset", () => {
  assert.deepEqual(parseTimestamp("2026-01-05T00:00:00"), { t: T, offset_s: null });
  assert.deepEqual(parseTimestamp("2026-01-05 00:00"), { t: T, offset_s: null });
});

test("epoch seconds and milliseconds (converted)", () => {
  assert.deepEqual(parseTimestamp(String(T)), { t: T, offset_s: 0 });
  assert.deepEqual(parseTimestamp(String(T * 1000)), { t: T, offset_s: 0 });
  assert.equal(parseTimestamp("72"), null);
  assert.equal(parseTimestamp("12345678901234"), null);
});

test("rejects nonsense", () => {
  for (const s of ["", "yesterday", "2026-13-01T00:00:00Z", "2026-01-05T25:00:00Z", "2026-01-05T00:00:00+15:00"]) assert.equal(parseTimestamp(s), null, s);
});

test("wall-clock times resolve in a zone, including across a DST change", () => {
  // Europe/Zurich: UTC+1 in January, UTC+2 in July.
  assert.equal(zoneOffsetAt(T, "Europe/Zurich"), 3600);
  assert.equal(zoneOffsetAt(T + 182 * 86400, "Europe/Zurich"), 7200);
  const wall = parseTimestamp("2026-01-05T01:00:00").t;
  assert.deepEqual(resolveWallTime(wall, "Europe/Zurich"), { t: T, offset_s: 3600 });
});
