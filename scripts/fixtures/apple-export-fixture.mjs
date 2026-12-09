// Synthetic Apple Health export archive generator (REL-209a, #30).
//
// Builds a ZIP that has the *reported* layout of a Health app export
// (apple_health_export/export.xml, export_cda.xml, workout-routes/, electrocardiograms/)
// filled with generated values only. The layout is grade B/C (third-party reports) until
// the owner's own run confirms it; this generator exists so the inspector and, later,
// the REL-209b (#75) parser can be tested without anyone's real data.
//
// Never commit the output. scripts/check_no_health_exports.mjs fails CI if an archive
// or export.xml is tracked.
//
// Usage (CLI): node scripts/fixtures/apple-export-fixture.mjs out.zip [--records N] [--xml-bytes BYTES] [--zip64] [--store]
import { createWriteStream } from "node:fs";
import { once } from "node:events";
import zlib from "node:zlib";

/** Sentinel values: an inspector report must never contain any of these. */
export const SENTINELS = {
  value: "173.31",
  date: "2031-02-03",
  source: "SENTINEL-WATCH",
  device: "SENTINEL-DEVICE-NAME",
  freeText: "SENTINEL-FREE-TEXT",
};

const DTD = `<!DOCTYPE HealthData [
<!-- Synthetic stand-in for the inline DTD reported in Health exports -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord)*)>
<!ATTLIST HealthData locale CDATA #REQUIRED>
<!ELEMENT ExportDate EMPTY>
<!ATTLIST ExportDate value CDATA #REQUIRED>
<!ELEMENT Me EMPTY>
<!ELEMENT Record ((MetadataEntry|HeartRateVariabilityMetadataList)*)>
<!ATTLIST Record type CDATA #REQUIRED unit CDATA #IMPLIED value CDATA #IMPLIED sourceName CDATA #REQUIRED>
]>`;

const pad = (n, w = 2) => String(n).padStart(w, "0");
/** Apple-style local timestamp "YYYY-MM-DD hh:mm:ss +hhmm" for epoch seconds at a fixed offset in minutes. */
export function appleTime(epochS, offsetMin) {
  const d = new Date((epochS + offsetMin * 60) * 1000);
  const sign = offsetMin < 0 ? "-" : "+";
  const a = Math.abs(offsetMin);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${sign}${pad(Math.floor(a / 60))}${pad(a % 60)}`;
}

// Deterministic PRNG so fixtures are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/**
 * Yields export.xml as string chunks. `records` is the approximate count of heart-rate records;
 * when `xmlBytes` is given, heart-rate records are repeated until roughly that many bytes are produced.
 */
export function* exportXml({ records = 2000, xmlBytes = 0, seed = 7, sentinels = true } = {}) {
  const r = rng(seed);
  const S = SENTINELS;
  const src = sentinels ? S.source : "Synthetic Watch";
  const dev = sentinels ? S.device : "Synthetic device";
  let bytes = 0;
  const out = (s) => { bytes += s.length; return s; };
  yield out(`<?xml version="1.0" encoding="UTF-8"?>\n${DTD}\n<HealthData locale="en_GB">\n`);
  // ExportDate carries the sentinel date; Me carries attribute values that must never surface.
  yield out(` <ExportDate value="${sentinels ? S.date + " 08:09:10 +0100" : appleTime(1.9e9, 60)}"/>\n`);
  yield out(` <Me HKCharacteristicTypeIdentifierDateOfBirth="${sentinels ? S.date : "1990-01-01"}" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>\n`);
  const now = sentinels ? Date.parse(S.date + "T08:00:00Z") / 1000 : 1.9e9;
  const recent = now - 7 * 86400; // a recent night
  const old = now - 400 * 86400; // older than 12 months
  const device = `&lt;&lt;HKDevice: 0x0&gt;, name:${dev}, manufacturer:Synthetic&gt;`;
  const rec = (type, unit, value, t, dur, offset, extra = "") =>
    `  <Record type="${type}" sourceName="${src}" sourceVersion="9.9" device="${device}"${unit ? ` unit="${unit}"` : ""} creationDate="${appleTime(t + dur, offset)}" startDate="${appleTime(t, offset)}" endDate="${appleTime(t + dur, offset)}"${value !== null ? ` value="${value}"` : ""}${extra ? ">\n" + extra + "  </Record>\n" : "/>\n"}`;

  // Heart rate: first the sentinel value, then generated values. Two UTC offsets occur.
  let t = recent;
  let n = 0;
  const hr = (off) => rec("HKQuantityTypeIdentifierHeartRate", "count/min", n === 0 && sentinels ? S.value : (50 + Math.round(r() * 40)).toString(), t, 0, off);
  const wantBytes = xmlBytes > 0;
  while (wantBytes ? bytes < xmlBytes - 20000 : n < records) {
    // One block of 64 records per yield keeps chunks reasonably sized.
    let block = "";
    for (let i = 0; i < 64 && (wantBytes ? bytes + block.length < xmlBytes - 20000 : n < records); i++, n++) {
      block += hr(n % 2000 < 1000 ? 60 : 120);
      t += 300;
    }
    yield out(block);
  }
  // Recent workout window: dense heart rate (every 5 s) for 30 min.
  const wRecent = recent + 3 * 3600;
  let block = "";
  for (let s = 0; s < 1800; s += 5) block += rec("HKQuantityTypeIdentifierHeartRate", "count/min", 120 + Math.round(r() * 30), wRecent + s, 0, 60);
  // Old workout window: condensed (one record per minute).
  for (let s = 0; s < 1800; s += 60) block += rec("HKQuantityTypeIdentifierHeartRate", "count/min", 110 + Math.round(r() * 30), old + s, 0, 60);
  yield out(block);
  // HRV with a beat-to-beat child list.
  const hrvChild = `   <HeartRateVariabilityMetadataList>\n    <InstantaneousBeatsPerMinute bpm="61" time="1:02:03.45 AM"/>\n   </HeartRateVariabilityMetadataList>\n`;
  yield out(rec("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", "ms", "41.5", recent + 600, 60, 60, hrvChild));
  // Sleep categories, including unspecified and the legacy value.
  for (const v of ["HKCategoryValueSleepAnalysisInBed", "HKCategoryValueSleepAnalysisAsleepCore", "HKCategoryValueSleepAnalysisAsleepDeep", "HKCategoryValueSleepAnalysisAsleepREM", "HKCategoryValueSleepAnalysisAwake", "HKCategoryValueSleepAnalysisAsleepUnspecified", "HKCategoryValueSleepAnalysisAsleep"])
    yield out(rec("HKCategoryTypeIdentifierSleepAnalysis", null, v, recent, 1800, 60));
  yield out(rec("HKQuantityTypeIdentifierRespiratoryRate", "count/min", "14.5", recent + 900, 0, 60));
  yield out(rec("HKQuantityTypeIdentifierStepCount", "count", "123", recent + 900, 60, 60));
  yield out(rec("HKQuantityTypeIdentifierOxygenSaturation", "%", "0.97", recent + 900, 0, 60));
  // Types outside the allow-list: must only be counted, never named.
  yield out(rec("HKQuantityTypeIdentifierBodyMass", "kg", "70.1", recent, 0, 60));
  yield out(rec("HKCategoryTypeIdentifierMindfulSession", null, "HKCategoryValueNotApplicable", recent, 600, 60, `   <MetadataEntry key="HKMetadataKeyNote" value="${sentinels ? S.freeText : "note"}"/>\n`));
  // Workouts: one recent, one older than 12 months.
  for (const [ws, off] of [[wRecent, 60], [old, 60]])
    yield out(`  <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" sourceName="${src}" sourceVersion="9.9" device="${device}" creationDate="${appleTime(ws + 1800, off)}" startDate="${appleTime(ws, off)}" endDate="${appleTime(ws + 1800, off)}">\n   <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${appleTime(ws, off)}" endDate="${appleTime(ws + 1800, off)}" average="${sentinels ? S.value : "130"}" unit="count/min"/>\n   <WorkoutRoute sourceName="${src}"><FileReference path="/workout-routes/route_${sentinels ? S.date : "2030-01-01"}_7.12pm.gpx"/></WorkoutRoute>\n  </Workout>\n`);
  yield out(`</HealthData>\n`);
}

const CDA = () => `<?xml version="1.0" encoding="UTF-8"?>\n<ClinicalDocument xmlns="urn:hl7-org:v3"><title>Synthetic</title><author>${SENTINELS.source}</author></ClinicalDocument>\n`;
const GPX = () => `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="${SENTINELS.source}"><trk><trkseg><trkpt lat="47.0" lon="8.0"><time>${SENTINELS.date}T01:02:03Z</time></trkpt></trkseg></trk></gpx>\n`;
const ECG = () => `Name,${SENTINELS.source}\nRecorded Date,${SENTINELS.date} 01:02:03 +0100\n\n${SENTINELS.value}\n`;

/**
 * Default entry list, in the layout reported for Health exports (unconfirmed).
 * Each entry: { name, data: string | (() => Iterable<string>) }
 */
export function defaultEntries(opts = {}) {
  return [
    { name: "apple_health_export/", dir: true },
    { name: "apple_health_export/export.xml", data: () => exportXml(opts) },
    { name: "apple_health_export/export_cda.xml", data: CDA() },
    { name: "apple_health_export/workout-routes/", dir: true },
    { name: `apple_health_export/workout-routes/route_${SENTINELS.date}_7.12pm.gpx`, data: GPX() },
    { name: "apple_health_export/workout-routes/route_2030-12-01_6.05am.gpx", data: GPX() },
    { name: "apple_health_export/electrocardiograms/", dir: true },
    { name: `apple_health_export/electrocardiograms/ecg_${SENTINELS.date}.csv`, data: ECG() },
  ];
}

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };

/**
 * Write a ZIP archive to `path`. Streams large entries; memory stays bounded.
 * Options: zip64 (force zip64 records), store (no compression), level (deflate level).
 * Returns { path, bytes, entries: [{name, uncompressed, compressed}] }.
 */
export async function writeZip(path, entries, { zip64 = false, store = false, level = 6 } = {}) {
  const ws = createWriteStream(path);
  let offset = 0;
  const write = async (buf) => {
    offset += buf.length;
    if (!ws.write(buf)) await once(ws, "drain");
  };
  const central = [];
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const method = e.dir || store ? 0 : 8;
    const headerOffset = offset;
    // Local header with data descriptor flag (bit 3): sizes follow the data.
    const flags = 0x0808; // bit 3 data descriptor, bit 11 UTF-8
    const localExtra = zip64 ? Buffer.concat([u16(1), u16(16), u64(0), u64(0)]) : Buffer.alloc(0);
    await write(Buffer.concat([u32(0x04034b50), u16(zip64 ? 45 : 20), u16(flags), u16(method), u16(0), u16(0x21), u32(0), u32(zip64 ? 0xffffffff : 0), u32(zip64 ? 0xffffffff : 0), u16(name.length), u16(localExtra.length), name, localExtra]));
    let crc = 0;
    let usize = 0;
    let csize = 0;
    if (!e.dir) {
      const src = typeof e.data === "function" ? e.data() : [e.data];
      if (method === 0) {
        for (const chunk of src) {
          const b = Buffer.from(chunk, "utf8");
          crc = zlib.crc32(b, crc); usize += b.length; csize += b.length;
          await write(b);
        }
      } else {
        const def = zlib.createDeflateRaw({ level });
        const pending = [];
        def.on("data", (d) => pending.push(d));
        const flushOut = async () => { while (pending.length) { const d = pending.shift(); csize += d.length; await write(d); } };
        for (const chunk of src) {
          const b = Buffer.from(chunk, "utf8");
          crc = zlib.crc32(b, crc); usize += b.length;
          if (!def.write(b)) await once(def, "drain");
          await flushOut();
        }
        def.end();
        await once(def, "end");
        await flushOut();
      }
    }
    const big = zip64 || usize >= 0xffffffff || csize >= 0xffffffff;
    await write(big ? Buffer.concat([u32(0x08074b50), u32(crc), u64(csize), u64(usize)]) : Buffer.concat([u32(0x08074b50), u32(crc), u32(csize), u32(usize)]));
    central.push({ name, method, crc, usize, csize, headerOffset, big, flags });
  }
  const cdStart = offset;
  for (const c of central) {
    const needOff = zip64 || c.headerOffset >= 0xffffffff;
    const extra = c.big || needOff ? Buffer.concat([u16(1), u16(c.big ? (needOff ? 24 : 16) : 8), ...(c.big ? [u64(c.usize), u64(c.csize)] : []), ...(needOff ? [u64(c.headerOffset)] : [])]) : Buffer.alloc(0);
    await write(Buffer.concat([
      u32(0x02014b50), u16(0x031e), u16(c.big || needOff ? 45 : 20), u16(c.flags), u16(c.method), u16(0), u16(0x21), u32(c.crc),
      u32(c.big ? 0xffffffff : c.csize), u32(c.big ? 0xffffffff : c.usize), u16(c.name.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0),
      u32(needOff ? 0xffffffff : c.headerOffset), c.name, extra,
    ]));
  }
  const cdSize = offset - cdStart;
  if (zip64) {
    const eocd64At = offset;
    await write(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(central.length), u64(central.length), u64(cdSize), u64(cdStart)]));
    await write(Buffer.concat([u32(0x07064b50), u32(0), u64(eocd64At), u32(1)]));
  }
  await write(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(zip64 ? 0xffff : central.length), u16(zip64 ? 0xffff : central.length), u32(zip64 ? 0xffffffff : cdSize), u32(zip64 ? 0xffffffff : cdStart), u16(0)]));
  ws.end();
  await once(ws, "finish");
  return { path, bytes: offset, entries: central.map((c) => ({ name: c.name.toString(), uncompressed: c.usize, compressed: c.csize })) };
}

export async function writeAppleFixture(path, opts = {}) {
  return writeZip(path, defaultEntries(opts), opts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const out = a[0];
  if (!out) { console.error("usage: apple-export-fixture.mjs out.zip [--records N] [--xml-bytes BYTES] [--zip64] [--store]"); process.exit(2); }
  const num = (k) => { const i = a.indexOf(k); return i > 0 ? Number(a[i + 1]) : undefined; };
  const res = await writeAppleFixture(out, { records: num("--records") ?? 2000, xmlBytes: num("--xml-bytes") ?? 0, zip64: a.includes("--zip64"), store: a.includes("--store"), level: num("--level") ?? 6 });
  console.log(JSON.stringify(res, null, 2));
}
