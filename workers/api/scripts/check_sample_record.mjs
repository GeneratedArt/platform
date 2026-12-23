#!/usr/bin/env node
// Lint for the record of a physical sample print (REL-411 #83, gate G8).
//
//   node scripts/check_sample_record.mjs ../../docs/release/sample-print-2027-01-15.md
//       [--artwork artwork.png --calibration calibration.png]
//
// Reads the block between <!-- sample-record:start --> and <!-- sample-record:end -->
// (docs/release/sample-print-template.md). Exits 1 when a field is missing or
// has the wrong form, when a measurement is outside the tolerance written in
// the record, or when it holds an address or a key. With the two files it also
// checks them against the master contract (src/masters/verify.ts) and their
// sha256 against the record. It contacts nothing.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHA = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const YES_NO = /^(yes|no)$/;
const TEXT = /^.{2,}$/;
const MM = /^\d{1,4}(\.\d{1,2})?$/;
/** top / right / bottom / left */
const FOUR = /^\d{1,3}(\.\d{1,2})?( \/ \d{1,3}(\.\d{1,2})?){3}$/;
export const FIELDS = {
  "Variant id": /^var_[a-z0-9_]+$/,
  Supplier: TEXT,
  "API version": TEXT,
  "Supplier SKU": TEXT,
  Paper: TEXT,
  "Tolerance written on": DATE,
  "Trim tolerance (mm)": MM,
  "Scale tolerance (mm per 100 mm)": MM,
  "Sandbox quote attached": /^yes$/,
  "Order date": DATE,
  "Order method": /^(dashboard|pipeline)$/,
  "Shipping method": TEXT,
  "Days to delivery": /^\d{1,3}$/,
  "Packaging and damage": TEXT,
  "Master size (px)": /^\d{3,5} x \d{3,5}$/,
  "Artwork file sha256": SHA,
  "Calibration file sha256": SHA,
  "Ordered sheet (mm)": /^\d{2,4} x \d{2,4}$/,
  "Measured on": DATE,
  "Sheet width (mm)": MM,
  "Sheet height (mm)": MM,
  "Edge to 3 mm line (mm)": FOUR,
  "Edge to 5 mm line (mm)": FOUR,
  "Trim line visible": /^(yes|no)( \/ (yes|no)){3}$/,
  "Horizontal 100 mm bar (mm)": MM,
  "Vertical 100 mm bar (mm)": MM,
  "Grey ramp cast": YES_NO,
  "Grey ramp first and last step seen": /^\d{1,2} \/ \d{1,2}$/,
  "Patch comparison": TEXT,
  "Line pair sharpness": TEXT,
  "Smallest readable text (pt)": /^(6|8|10|none)$/,
  "Packing slip and label show": TEXT,
  "Photos with a ruler, no address in frame": /^yes$/,
  Outcome: /^(approved|approved with corrections|rejected)$/,
  Corrections: TEXT,
  "Second sample or waiver": TEXT,
  "Owner name": TEXT,
  "Owner decision date": DATE,
};
const FORBIDDEN = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, "an email address"],
  [/\b(test|live|sk|pk)_[A-Za-z0-9]{8,}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "a key"],
  [/^-\s*(address|delivery address|street|phone)\s*:/im, "an address or phone field"],
];

export function checkSampleRecord(text) {
  const m = /<!-- sample-record:start -->([\s\S]*?)<!-- sample-record:end -->/.exec(text);
  if (!m) return { errors: ["no sample-record block"], values: {} };
  const errors = [];
  const values = {};
  for (const line of m[1].split("\n")) {
    const f = /^-\s*([^:]+):\s*(.*)$/.exec(line.trim());
    if (!f) continue;
    if (f[1] in values) errors.push(`${f[1]}: given twice`);
    values[f[1].trim()] = f[2].trim();
  }
  for (const [name, re] of Object.entries(FIELDS)) {
    const v = values[name];
    if (v === undefined) errors.push(`${name}: missing`);
    else if (v === "" || /^<fill/.test(v)) errors.push(`${name}: not filled`);
    else if (!re.test(v)) errors.push(`${name}: wrong form`);
  }
  for (const k of Object.keys(values)) if (!(k in FIELDS)) errors.push(`${k}: unknown field`);
  for (const [re, what] of FORBIDDEN) if (re.test(text)) errors.push(`the record holds ${what}`);
  if (errors.length) return { errors, values };

  if (values["Tolerance written on"] > values["Measured on"]) errors.push("the tolerance was written after measuring");
  if (values["Order date"] > values["Measured on"]) errors.push("measured before it was ordered");
  if (values["Artwork file sha256"] === values["Calibration file sha256"]) errors.push("both files have one sha256");
  const approved = values.Outcome !== "rejected";
  if (approved) {
    const n = (k) => Number(values[k]);
    const trim = n("Trim tolerance (mm)");
    const [w, h] = values["Ordered sheet (mm)"].split(" x ").map(Number);
    if (Math.abs(n("Sheet width (mm)") - w) > trim) errors.push("Sheet width (mm): outside the trim tolerance");
    if (Math.abs(n("Sheet height (mm)") - h) > trim) errors.push("Sheet height (mm): outside the trim tolerance");
    values["Edge to 5 mm line (mm)"].split(" / ").map(Number).forEach((d, i) => {
      const side = ["top", "right", "bottom", "left"][i];
      if (d <= 0) errors.push(`the 5 mm line is not on the sheet (${side})`);
      else if (Math.abs(d - 5) > trim) errors.push(`Edge to 5 mm line (mm): ${side} is outside the trim tolerance`);
    });
    for (const k of ["Horizontal 100 mm bar (mm)", "Vertical 100 mm bar (mm)"]) if (Math.abs(n(k) - 100) > n("Scale tolerance (mm per 100 mm)")) errors.push(`${k}: outside the scale tolerance`);
    if (values["Grey ramp cast"] === "yes") errors.push("approved with a visible colour cast");
  }
  if (values.Outcome === "approved with corrections") {
    if (!/#\d+/.test(values.Corrections)) errors.push("Corrections: link the issue that carries the changed values");
    if (/^none$/i.test(values["Second sample or waiver"])) errors.push("Second sample or waiver: needed with corrections");
  }
  return { errors, values };
}

/** Both files against the size in the record, with the code that checks every master. */
export async function checkSampleFiles(values, files) {
  const { build } = await import("esbuild");
  const dir = mkdtempSync(join(tmpdir(), "ga-sample-"));
  try {
    await build({ entryPoints: [join(API, "src", "masters", "verify.ts")], bundle: true, format: "esm", platform: "node", outfile: join(dir, "verify.mjs"), logLevel: "silent" });
    const { verifyMasterStream } = await import(pathToFileURL(join(dir, "verify.mjs")).href);
    const [width, height] = values["Master size (px)"].split(" x ").map(Number);
    const errors = [];
    for (const [field, path] of Object.entries(files)) {
      const r = await verifyMasterStream(new Blob([readFileSync(path)]).stream(), { width, height });
      if (!r.ok) errors.push(`${field}: the file is not a valid master (${r.code})`);
      if (r.sha256 !== values[field]) errors.push(`${field}: the file is ${r.sha256}`);
    }
    return errors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const path = args[0] && !args[0].startsWith("--") ? args[0] : null;
  if (!path) { console.error("check_sample_record: give the record's path"); process.exit(2); }
  const { errors, values } = checkSampleRecord(readFileSync(resolve(path), "utf8"));
  const files = { "Artwork file sha256": opt("--artwork"), "Calibration file sha256": opt("--calibration") };
  if (!errors.length && files["Artwork file sha256"] && files["Calibration file sha256"]) errors.push(...(await checkSampleFiles(values, files)));
  for (const e of errors) console.error(`check_sample_record: ${e}`);
  if (errors.length) process.exit(1);
  console.log(`check_sample_record: ok (${values.Outcome})`);
}
