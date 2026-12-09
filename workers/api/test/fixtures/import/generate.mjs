// Seeded generators for import and window-picker fixtures (REL-206/REL-208).
// Generated at test time; never committed as data. Values are synthetic.
import { mulberry32, T0 } from "../signals/generate.mjs";
export { T0, mulberry32 };

export const SENTINEL = { value: 173.31, epoch: 1_930_000_000, fileName: "SENTINEL-FILE-NAME.csv", column: "SENTINEL_COLUMN" };

const pad = (n) => String(n).padStart(2, "0");
/** ISO 8601 with offset for unix seconds at a fixed offset (seconds). */
export function iso(t, off = 0) {
  const d = new Date((t + off) * 1000);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${sign}${pad(Math.floor(a / 3600))}:${pad((a % 3600) / 60)}`;
}

/**
 * Runs of heart-rate samples. `runs`: [{ start, seconds, every, offset? , gapsAt? }].
 * Returns { rows: [{t, off, hr, cad, steps}], csv(sep, opts) }.
 */
export function hrRuns(runs, seed = 3) {
  const r = mulberry32(seed);
  const rows = [];
  for (const run of runs) {
    for (let s = 0; s < run.seconds; s += run.every) {
      const t = run.start + s;
      if (run.hole && t >= run.hole[0] && t < run.hole[1]) continue;
      const off = typeof run.offset === "function" ? run.offset(t) : run.offset ?? 3600;
      rows.push({ t, off, hr: Math.round(55 + 20 * Math.sin(s / 1800) + r() * 6), cad: Math.round(r() * 3), steps: Math.round(r() * 40) });
    }
  }
  return rows;
}

export function toCsv(rows, { sep = ",", header = true, quoteHeader = false, decimalComma = false, naive = false } = {}) {
  const q = (s) => (quoteHeader ? `"${s}"` : s);
  const lines = header ? [[q("timestamp"), q("heart_rate"), q("cadence"), q("steps")].join(sep)] : [];
  for (const x of rows) {
    const t = naive ? iso(x.t, x.off).slice(0, 19) : iso(x.t, x.off);
    const hr = decimalComma ? String(x.hr + 0.5).replace(".", ",") : String(x.hr);
    lines.push([t, hr, x.cad, x.steps].join(sep));
  }
  return lines.join("\n") + "\n";
}

export function toGpx(rows) {
  return `<?xml version="1.0"?>\n<gpx version="1.1" creator="synthetic" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><trkseg>\n` +
    rows.map((x) => `<trkpt lat="47.3769" lon="8.5417"><ele>408.2</ele><time>${iso(x.t, 0).replace("+00:00", "Z")}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${x.hr}</gpxtpx:hr><gpxtpx:cad>${x.cad}</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>`).join("\n") +
    `\n</trkseg></trk></gpx>\n`;
}

export function toTcx(rows) {
  return `<?xml version="1.0"?>\n<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Lap><Track>\n` +
    rows.map((x) => `<Trackpoint><Time>${iso(x.t, 0)}</Time><Position><LatitudeDegrees>47.3769</LatitudeDegrees><LongitudeDegrees>8.5417</LongitudeDegrees></Position><AltitudeMeters>408</AltitudeMeters><HeartRateBpm><Value>${x.hr}</Value></HeartRateBpm><Cadence>${x.cad}</Cadence></Trackpoint>`).join("\n") +
    `\n</Track></Lap></Activity></Activities></TrainingCenterDatabase>\n`;
}

/** A ReadableStream of bytes from a string, in chunks of `size` bytes. */
export function streamOf(text, size = 65536) {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    pull(ctl) {
      if (i >= bytes.length) { ctl.close(); return; }
      ctl.enqueue(bytes.slice(i, i + size));
      i += size;
    },
  });
}
