// REL-208 (#51): streaming CSV parser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";

const { CsvParser, parseCsvText, cellNumber, detectSeparator, CsvError } = await bundleClient({
  "client/import/csv": ["CsvParser", "parseCsvText", "cellNumber", "detectSeparator", "CsvError"],
});

const chunked = (text, size, sep) => {
  const rows = [];
  const p = new CsvParser((r) => rows.push(r), sep);
  for (let i = 0; i < text.length; i += size) p.push(text.slice(i, i + size));
  p.end();
  return rows;
};

test("quoted separator, doubled quote and line break inside quotes", () => {
  const text = 'a,b,c\n"x,y",1,"say ""hi"""\n"line\nbreak",2,z\n';
  const { rows } = parseCsvText(text);
  assert.deepEqual(rows, [["a", "b", "c"], ["x,y", "1", 'say "hi"'], ["line\nbreak", "2", "z"]]);
});

test('today\'s defect: "a,b",1 is two cells, not three', () => {
  assert.deepEqual(parseCsvText('"a,b",1\n').rows, [["a,b", "1"]]);
});

test("semicolon separator with decimal commas, BOM and CRLF", () => {
  const text = "﻿time;hr\r\n2026-01-05T00:00:00Z;61,5\r\n2026-01-05T00:01:00Z;62,25\r\n";
  const { rows, separator } = parseCsvText(text);
  assert.equal(separator, ";");
  assert.deepEqual(rows, [["time", "hr"], ["2026-01-05T00:00:00Z", "61,5"], ["2026-01-05T00:01:00Z", "62,25"]]);
  assert.equal(cellNumber("61,5", ";"), 61.5);
  assert.ok(Number.isNaN(cellNumber("61,5", ",")));
});

test("tab separator", () => {
  assert.equal(detectSeparator("a\tb\tc\n1\t2\t3\n"), "\t");
  assert.deepEqual(parseCsvText("a\tb\n1\t2\n").rows, [["a", "b"], ["1", "2"]]);
});

test("one byte per chunk gives the same result as one chunk", () => {
  const text = '﻿name;"value; with sep"\r\n"multi\r\nline";"1,5"\r\n"q""uote";2\r\n\r\nlast;3';
  const whole = parseCsvText(text).rows;
  for (const size of [1, 2, 3, 7]) assert.deepEqual(chunked(text, size), whole, `chunk size ${size}`);
});

test("unterminated quote is a typed error", () => {
  assert.throws(() => parseCsvText('a,b\n"open,1\n2,3\n'), (e) => e instanceof CsvError && e.code === "csv_unterminated_quote");
});

test("blank lines are skipped; quoted empty and spaces kept as written", () => {
  assert.deepEqual(parseCsvText('a,b\n\n" x ",\n').rows, [["a", "b"], [" x ", ""]]);
});

test("cellNumber accepts plain decimals and exponents only", () => {
  assert.equal(cellNumber(" 72 ", ","), 72);
  assert.equal(cellNumber("1e3", ","), 1000);
  for (const s of ["", "72bpm", "0x10", "1,2,3", "NaN", "Infinity"]) assert.ok(Number.isNaN(cellNumber(s, ",")), s);
});
