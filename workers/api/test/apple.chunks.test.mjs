// REL-209b (#75): chunk boundaries, cancel mid-stream and retry, in node. The same checks run in
// Chromium and WebKit through test/browser/apple-chunks.browser.test.mjs. Synthetic text only.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, openAsBlob } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { TRICKY_XML, runChunkChecks } from "./fixtures/apple-chunks.mjs";

const G = await import(join(apiDir, "..", "..", "scripts/fixtures/apple-export-fixture.mjs"));
const A = await bundleClient({
  "client/import/apple/parse": ["indexExport", "extractHeartRate", "tagScanner"],
  "client/import/apple/zip": ["AppleError"],
});
const dir = mkdtempSync(join(tmpdir(), "apple-chunks-"));
after(() => rmSync(dir, { recursive: true, force: true }));

export async function chunkZips(where) {
  const entries = [{ name: "apple_health_export/", dir: true }, { name: "apple_health_export/export.xml", data: TRICKY_XML }];
  await G.writeZip(join(where, "stored.zip"), entries, { store: true });
  await G.writeZip(join(where, "deflated.zip"), entries, {});
  return { stored: join(where, "stored.zip"), deflated: join(where, "deflated.zip") };
}

test("chunk boundaries: every split of the text, fixed-size reads stored and deflated, cancel at a read boundary and retry", async () => {
  const p = await chunkZips(dir);
  const { errors, report } = await runChunkChecks(A, { stored: await openAsBlob(p.stored), deflated: await openAsBlob(p.deflated) });
  assert.deepEqual(errors, []);
  assert.equal(report.split_offsets, report.xml_bytes - 1, "every byte offset was tried");
  assert.equal(report.cancels.length, 8);
  console.log(`APPLE-CHUNKS node ${JSON.stringify({ xml_bytes: report.xml_bytes, split_offsets: report.split_offsets, cancels: report.cancels.map((c) => `${c.kind}/${c.op}@${c.abort_after_read}of${c.of_reads}`) })}`);
});
