// REL-208 (#51): two-pass engine — column stats, suggested columns, typed errors, progress, cancel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { hrRuns, T0, toCsv, streamOf, SENTINEL } from "./fixtures/import/generate.mjs";

const { scanFile, readFile, ImportError, precheck, isPhone, limitFor, LIMITS, maxRowsFor, peakReadBytes, PHONE_READ_BUDGET, errorCopy } = await bundleClient({
  "client/import/engine": ["scanFile", "readFile"],
  "client/import/limits": ["ImportError", "precheck", "isPhone", "limitFor", "LIMITS", "maxRowsFor", "peakReadBytes", "PHONE_READ_BUDGET"],
  "client/make/import-panel": ["errorCopy"],
});
const rows = hrRuns([{ start: T0, seconds: 3600, every: 10 }]);

test("three numeric columns: listed with counts, heart rate suggested, time column found", async () => {
  const scan = await scanFile(streamOf(toCsv(rows), 4096), "csv");
  assert.deepEqual(scan.columns.map((c) => c.name), ["timestamp", "heart_rate", "cadence", "steps"]);
  assert.equal(scan.suggestedTime, 0);
  assert.equal(scan.suggestedValue, 1);
  assert.equal(scan.columns[1].numericCount, rows.length);
  assert.equal(scan.columns[0].isTime, true);
  assert.match(scan.columns[1].looksLike, /Whole numbers, no gaps/);
  // Choosing another column changes the values read.
  const a = await readFile(streamOf(toCsv(rows)), "csv", 1, 0, { hasHeader: true, separator: "," });
  const b = await readFile(streamOf(toCsv(rows)), "csv", 3, 0, { hasHeader: true, separator: "," });
  assert.equal(a.n, rows.length);
  assert.notDeepEqual([...a.v.slice(0, 20)], [...b.v.slice(0, 20)]);
  assert.equal(a.t[0], T0);
  assert.equal(a.offset[0], 3600);
});

test("no header row: columns are named Column n", async () => {
  const scan = await scanFile(streamOf(toCsv(rows, { header: false })), "csv");
  assert.equal(scan.hasHeader, false);
  assert.deepEqual(scan.columns.map((c) => c.name), ["Column 1", "Column 2", "Column 3", "Column 4"]);
});

test("semicolon CSV with decimal commas reads values", async () => {
  const text = toCsv(rows.slice(0, 50), { sep: ";", decimalComma: true });
  const scan = await scanFile(streamOf(text, 7), "csv");
  const r = await readFile(streamOf(text, 7), "csv", scan.suggestedValue, scan.suggestedTime, { hasHeader: true, separator: scan.separator });
  assert.equal(r.v[0], rows[0].hr + 0.5);
});

test("typed errors: no numeric column, constant column, unterminated quote, not json, too many rows", async () => {
  const rej = (p, code) => assert.rejects(p, (e) => e instanceof ImportError && e.code === code);
  await rej(scanFile(streamOf("name,note\nx,y\n" + "a,b\n".repeat(20)), "csv"), "no_numeric_column");
  const constant = "t,v\n" + Array.from({ length: 20 }, (_, i) => `${T0 + i * 60},5`).join("\n");
  const scan = await scanFile(streamOf(constant), "csv");
  await rej(readFile(streamOf(constant), "csv", 1, 0, { hasHeader: true }), "constant_column");
  assert.equal(scan.columns[1].varies, false);
  await rej(scanFile(streamOf('a,b\n"open,1\n2,3\n'), "csv"), "csv_unterminated_quote");
  await rej(scanFile(streamOf("{not json"), "json"), "not_json");
  await rej(scanFile(streamOf(toCsv(rows)), "csv", { maxRows: 100 }), "too_many_rows");
});

test("JSON: longest-array rule, object rows", async () => {
  const data = { meta: { n: 1 }, readings: rows.slice(0, 40).map((x) => ({ time: new Date(x.t * 1000).toISOString(), bpm: x.hr })) };
  const text = JSON.stringify(data);
  const scan = await scanFile(streamOf(text), "json");
  assert.deepEqual(scan.columns.map((c) => c.name), ["time", "bpm"]);
  const r = await readFile(streamOf(text), "json", scan.suggestedValue, scan.suggestedTime);
  assert.equal(r.n, 40);
});

test("progress is reported at most ten times a second, and a cancel flag stops reading", async () => {
  const big = toCsv(hrRuns([{ start: T0, seconds: 86400 * 3, every: 5 }]));
  const ticks = [];
  await scanFile(streamOf(big, 8192), "csv", { onProgress: (b, r) => ticks.push(Date.now()), progressEveryMs: 100 });
  for (let i = 2; i < ticks.length - 1; i++) assert.ok(ticks[i] - ticks[i - 1] >= 95, "spacing");
  const flag = { aborted: false };
  const p = scanFile(streamOf(big, 8192), "csv", { signal: flag, onProgress: () => { flag.aborted = true; }, progressEveryMs: 0 });
  await assert.rejects(p, (e) => e.code === "cancelled");
});

test("limits: type and size checks before reading; phone test; JSON lower", () => {
  assert.throws(() => precheck("x.zip", 10, false), (e) => e.code === "health_export_unsupported");
  assert.throws(() => precheck("x.pdf", 10, false), (e) => e.code === "unsupported_type");
  assert.throws(() => precheck("x.csv", LIMITS.phone.stream + 1, true), (e) => e.code === "too_large");
  assert.equal(precheck("x.csv", LIMITS.phone.stream + 1, false), "csv");
  assert.ok(limitFor("json", false) < limitFor("csv", false));
  assert.equal(isPhone({ coarsePointer: true, viewportWidth: 390 }), true);
  assert.equal(isPhone({ coarsePointer: true, viewportWidth: 1024 }), false);
  assert.equal(isPhone({ coarsePointer: false, viewportWidth: 1440, deviceMemory: 4 }), true);
  assert.equal(isPhone({ coarsePointer: false, viewportWidth: 1440 }), false);
});

test("errors carry a code and row only: no file name, column name or value", async () => {
  const text = `${SENTINEL.column},other\n` + `"${SENTINEL.value},1\n`;
  try { await scanFile(streamOf(text), "csv"); assert.fail("should throw"); }
  catch (e) {
    const s = JSON.stringify({ ...e, message: e.message });
    assert.ok(!s.includes(SENTINEL.column) && !s.includes(String(SENTINEL.value)));
    assert.equal(e.code, "csv_unterminated_quote");
  }
});

test("phone memory bound (#51): a lower row cap on phones keeps the read pass under the stated budget", async () => {
  assert.equal(maxRowsFor(true), LIMITS.phone.maxRows);
  assert.equal(maxRowsFor(false), LIMITS.computer.maxRows);
  assert.ok(LIMITS.phone.maxRows < LIMITS.computer.maxRows);
  // Worst case at the phone cap is inside the budget; the computer cap would not be.
  assert.ok(peakReadBytes(LIMITS.phone.maxRows) <= PHONE_READ_BUDGET, `${peakReadBytes(LIMITS.phone.maxRows)} bytes`);
  assert.ok(peakReadBytes(LIMITS.computer.maxRows) > PHONE_READ_BUDGET);
  // The figure follows the engine's doubling: just past a power of two costs the next capacity.
  assert.ok(peakReadBytes(4097) > peakReadBytes(4096));
  // The cap is enforced in both passes: a series one row over the phone cap (shrunk here) stops.
  const small = hrRuns([{ start: T0, seconds: 600, every: 1 }]);
  await assert.rejects(scanFile(streamOf(toCsv(small)), "csv", { maxRows: 300 }), (e) => e.code === "too_many_rows");
  await assert.rejects(readFile(streamOf(toCsv(small)), "csv", 1, 0, { maxRows: 300 }), (e) => e.code === "too_many_rows");
  // The message names the phone cap and points to a computer.
  const c = errorCopy("too_many_rows", true);
  assert.match(c.body, /1 million rows on a phone/);
  assert.ok(c.tries.some((t) => /computer/.test(t)));
  assert.match(errorCopy("too_many_rows", false).body, /5 million rows/);
});
