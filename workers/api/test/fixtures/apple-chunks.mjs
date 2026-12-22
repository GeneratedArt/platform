// REL-209b (#75): chunk-boundary checks for the Apple export parser. Browser-safe (no node
// imports): apple.chunks.test.mjs runs it in node and apple-chunks.browser.test.mjs runs the same
// code in Chromium and WebKit. Synthetic text only; no real export.
//
// What a stream can do to the parser: split a tag, an attribute value, a comment, a CDATA
// section, the DOCTYPE subset or a multi-byte UTF-8 character across two reads, and stop at any
// read when the person cancels. The parser must give the same answer for every split, stop
// reading when cancelled and give the same answer again on retry.

const HR = "HKQuantityTypeIdentifierHeartRate";
const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
const pad = (n) => String(n).padStart(2, "0");
/** "YYYY-MM-DD hh:mm:ss +0100" for epoch seconds, as Health writes local time with its offset. */
const at = (s) => { const d = new Date((s + 3600) * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0100`; };

export const NIGHT_START = 1_900_000_000; // a synthetic night, nowhere near today
export const HR_IN_NIGHT = 48;
export const SLEEP_RECORDS = 4;

/** Hand-made export.xml with every construct a split can land in. */
export const TRICKY_XML = (() => {
  const src = "Montre synthétique — ✓ 🫀"; // 2-, 3- and 4-byte UTF-8 characters
  const dev = "&lt;&lt;HKDevice: 0x0&gt;, name:a>b c/>d, manufacturer:Synthetic&gt;"; // > and /> inside quotes
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [\n<!-- inside the subset: < > ]] -->\n<!ELEMENT HealthData (ExportDate,Me,(Record|Workout)*)>\n<!ATTLIST Record type CDATA #REQUIRED value CDATA #IMPLIED sourceName CDATA #REQUIRED>\n]>\n`;
  x += `<HealthData locale="fr_CH">\n <ExportDate value="${at(NIGHT_START + 86400)}"/>\n <Me HKCharacteristicTypeIdentifierBiologicalSex='HKBiologicalSexNotSet'/>\n`;
  x += ` <!-- a comment, x > y, with <Record type="${HR}" startDate="${at(NIGHT_START + 90)}" value="999"/> inside -->\n`;
  x += ` <![CDATA[ a > b <Record type="${HR}" startDate="${at(NIGHT_START + 60)}" value="998"/> ]]>\n`;
  x += ` <?synthetic-pi a="1" b>c ?>\n`;
  for (let i = 0; i < SLEEP_RECORDS; i++) {
    const s = NIGHT_START + i * 1800;
    x += `  <Record type="${SLEEP}" sourceName="${src}" device="${dev}" startDate="${at(s)}" endDate="${at(s + 1800)}" value="HKCategoryValueSleepAnalysisAsleepCore"/>\n`;
  }
  for (let i = 0; i < HR_IN_NIGHT; i++) {
    const s = NIGHT_START + 30 + i * 150;
    const v = 48 + ((i * 7) % 31);
    // Alternate the empty-element form with the open/close form that has a child entry.
    x += i % 3
      ? `  <Record type="${HR}" sourceName="${src}" unit="count/min" device="${dev}" startDate="${at(s)}" endDate="${at(s)}" value="${v}"/>\n`
      : `  <Record\n    type="${HR}" sourceName="${src}" unit='count/min'\n    startDate="${at(s)}" endDate="${at(s)}" value="${v}">\n   <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="0"/>\n  </Record>\n`;
  }
  // Heart rate outside the night window, and a workout with children.
  x += `  <Record type="${HR}" sourceName="${src}" unit="count/min" startDate="${at(NIGHT_START - 3600)}" endDate="${at(NIGHT_START - 3600)}" value="70"/>\n`;
  x += `  <Workout workoutActivityType="HKWorkoutActivityTypeCycling" sourceName="${src}" startDate="${at(NIGHT_START + 40000)}" endDate="${at(NIGHT_START + 41800)}">\n   <WorkoutStatistics type="${HR}" average="130"/>\n  </Workout>\n`;
  x += `</HealthData>\n`;
  return x;
})();

/** The tags the scanner reports when the text arrives as these byte chunks, decoded as the parser does. */
export function scanTags(tagScanner, bytes, sizes) {
  const tags = [];
  const s = tagScanner((kind, name, a) => tags.push(`${kind} ${name}${a.replace(/\s+/g, " ")}`));
  const dec = new TextDecoder();
  let i = 0, k = 0;
  while (i < bytes.length) {
    const n = Array.isArray(sizes) ? sizes[k++ % sizes.length] : sizes;
    s.push(dec.decode(bytes.subarray(i, i + n), { stream: true }));
    i += n;
  }
  s.push(dec.decode());
  return tags;
}

/**
 * A Blob stand-in whose ranged stream() hands out exactly `chunk` bytes per read and reports each
 * read to `hooks.onPull(i)`. slice().arrayBuffer() (the ZIP directory reads) is the real Blob's.
 */
export function chunkedBlob(blob, chunk, hooks = {}) {
  const state = { pulls: 0, cancelled: false, pullsAfterCancel: 0, streams: 0 };
  const view = (a, b) => ({
    size: b - a,
    arrayBuffer: () => blob.slice(a, b).arrayBuffer(),
    slice: (s = 0, e = b - a) => view(a + s, a + Math.min(e, b - a)),
    stream() {
      state.streams++;
      let bytes = null, pos = 0;
      return new ReadableStream({
        async pull(ctl) {
          if (state.cancelled) state.pullsAfterCancel++;
          bytes ??= new Uint8Array(await blob.slice(a, b).arrayBuffer());
          if (pos >= bytes.length) { ctl.close(); return; }
          const i = state.pulls++;
          ctl.enqueue(bytes.slice(pos, pos + chunk));
          pos += chunk;
          hooks.onPull?.(i);
        },
        cancel() { state.cancelled = true; },
      }, { highWaterMark: 0 });
    },
  });
  const v = view(0, blob.size);
  return { blob: v, state, reset() { state.pulls = 0; state.cancelled = false; state.pullsAfterCancel = 0; } };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hrSummary = (r) => ({ n: r.n, t: Array.from(r.t), v: Array.from(r.v), o: Array.from(r.offset) });

/**
 * Runs every check; returns { errors, report }. `A` holds tagScanner, indexExport, extractHeartRate
 * and AppleError from client/import/apple; `zips` holds { stored, deflated } Blobs of TRICKY_XML.
 */
export async function runChunkChecks(A, zips) {
  const errors = [];
  const report = { xml_bytes: 0, split_offsets: 0, chunk_sizes: [1, 2, 3, 5, 7], blob_chunks: [1, 3, 7, 64, 4096], cancels: [] };
  const fail = (m) => errors.push(m);

  // 1. Tag scan: every two-way split, then fixed and mixed chunk sizes, equal the whole read.
  const bytes = new TextEncoder().encode(TRICKY_XML);
  report.xml_bytes = bytes.length;
  const whole = scanTags(A.tagScanner, bytes, bytes.length);
  if (whole.some((t) => /value="99[89]"/.test(t))) fail("a record inside a comment or CDATA was reported as a tag");
  const hrTags = whole.filter((t) => t.startsWith("empty Record") || t.startsWith("open Record")).filter((t) => t.includes(HR)).length;
  if (hrTags !== HR_IN_NIGHT + 1) fail(`heart-rate tags ${hrTags}, expected ${HR_IN_NIGHT + 1}`);
  for (let cut = 1; cut < bytes.length; cut++) {
    const got = scanTags(A.tagScanner, bytes, [cut, bytes.length]);
    if (!same(got, whole)) { fail(`two-way split at byte ${cut} changes the tags`); break; }
    report.split_offsets++;
  }
  for (const n of [...report.chunk_sizes, [1, 4, 2, 9, 3]]) if (!same(scanTags(A.tagScanner, bytes, n), whole)) fail(`chunk size ${JSON.stringify(n)} changes the tags`);

  // 2. Index and extract through fixed-size reads, stored and deflated, equal the real Blob.
  const base = await A.indexExport(zips.stored);
  const night = base.windows.find((w) => w.kind === "night");
  if (!night || base.heart_rate_records !== HR_IN_NIGHT + 1 || base.sleep_records !== SLEEP_RECORDS) fail(`baseline index ${JSON.stringify(base)}`);
  const baseHr = night ? hrSummary(await A.extractHeartRate(zips.stored, night)) : null;
  if (baseHr && baseHr.n !== HR_IN_NIGHT) fail(`baseline extract n=${baseHr.n}, expected ${HR_IN_NIGHT}`);
  for (const kind of ["stored", "deflated"]) {
    for (const c of report.blob_chunks) {
      const cb = chunkedBlob(zips[kind], c);
      if (!same(await A.indexExport(cb.blob), base)) fail(`${kind} index at ${c}-byte reads differs`);
      if (night && !same(hrSummary(await A.extractHeartRate(cb.blob, night)), baseHr)) fail(`${kind} extract at ${c}-byte reads differs`);
    }
  }

  // 3. Cancel at a read boundary (first, middle, last-but-one read), then retry on the same file.
  for (const kind of ["stored", "deflated"]) {
    const probe = chunkedBlob(zips[kind], 7);
    await A.indexExport(probe.blob);
    const P = probe.state.pulls;
    for (const [op, k] of [["index", 0], ["index", Math.floor(P / 2)], ["index", P - 2], ["extract", Math.floor(P / 2)]]) {
      const signal = { aborted: false };
      const cb = chunkedBlob(zips[kind], 7, { onPull: (i) => { if (i === k) signal.aborted = true; } });
      const run = (sig) => (op === "index" ? A.indexExport(cb.blob, { signal: sig }) : A.extractHeartRate(cb.blob, night, { signal: sig }));
      let code = null;
      try { await run(signal); } catch (e) { code = e instanceof A.AppleError ? e.code : String(e); }
      const stoppedAt = cb.state.pulls;
      // Through DecompressionStream the cancel reaches the file stream via the pipe, a task later.
      for (let w = 0; w < 50 && !cb.state.cancelled; w++) await new Promise((r) => setTimeout(r, 10));
      const pullsAtCancel = cb.state.pulls;
      const rec = { kind, op, abort_after_read: k, of_reads: P, code, reads_before_stop: pullsAtCancel, stream_cancelled: cb.state.cancelled, reads_after_cancel: cb.state.pullsAfterCancel };
      if (code !== "cancelled") fail(`${kind} ${op} cancel after read ${k}: got ${code}`);
      // Stored: the parser reads the file stream itself, so cancel must reach it. Deflated: the pipe into
      // DecompressionStream may already have read the whole (small) compressed entry; then there is
      // nothing left to cancel, and what matters is that no read happens after the cancel.
      rec.source = cb.state.cancelled ? "cancelled" : pullsAtCancel >= P ? "already fully read" : "open";
      if (rec.source === "open" || (kind === "stored" && !cb.state.cancelled)) fail(`${kind} ${op} cancel after read ${k}: the file stream is still open (${pullsAtCancel}/${P} reads)`);
      if (cb.state.pullsAfterCancel > 0) fail(`${kind} ${op} cancel after read ${k}: ${cb.state.pullsAfterCancel} reads after cancel`);
      if (kind === "stored" && stoppedAt > k + 2) fail(`stored ${op} cancel after read ${k}: kept reading to ${stoppedAt}`);
      cb.reset();
      const again = await run({ aborted: false });
      rec.retry_equal = op === "index" ? same(again, base) : same(hrSummary(again), baseHr);
      if (!rec.retry_equal) fail(`${kind} ${op} retry after cancel differs`);
      report.cancels.push(rec);
    }
  }
  return { errors, report };
}
