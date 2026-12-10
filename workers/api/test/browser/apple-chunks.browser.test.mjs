// REL-209b (#75): the chunk-boundary, cancel-at-a-read and retry checks of
// test/fixtures/apple-chunks.mjs, in a real browser: Chromium by default, WebKit with
// GA_BROWSER=webkit (picker-import.yml). Same synthetic text as test/apple.chunks.test.mjs.
// Playwright WebKit on Linux is the engine, not Safari on an iPhone: the physical-device run
// (G4) and its memory ceiling stay a manual gate.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { TRICKY_XML } from "../fixtures/apple-chunks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..", "..");
const BROWSER = process.env.GA_BROWSER ?? "chromium";
let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }
const G = await import(join(repo, "scripts/fixtures/apple-export-fixture.mjs"));

if (!playwright) {
  test("apple chunks (browser)", { skip: "playwright not installed" }, () => {});
} else {
  let server, base, browser, dir;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ga-apple-chunks-"));
    const entries = [{ name: "apple_health_export/", dir: true }, { name: "apple_health_export/export.xml", data: TRICKY_XML }];
    await G.writeZip(join(dir, "stored.zip"), entries, { store: true });
    await G.writeZip(join(dir, "deflated.zip"), entries, {});
    const js = (await build({ entryPoints: [join(here, "apple-chunks.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
    const routes = {
      "/": ["text/html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>apple chunks</title></head><body><script src="/c.js"></script></body></html>`],
      "/c.js": ["text/javascript", js],
      "/stored.zip": ["application/zip", readFileSync(join(dir, "stored.zip"))],
      "/deflated.zip": ["application/zip", readFileSync(join(dir, "deflated.zip"))],
    };
    server = createServer((req, res) => {
      const f = routes[new URL(req.url, "http://x").pathname];
      if (!f) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "content-type": f[0], "cache-control": "no-store" }).end(f[1]);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await playwright[BROWSER].launch();
  });
  after(async () => { await browser?.close(); server?.close(); rmSync(dir, { recursive: true, force: true }); });

  test(`[${BROWSER}] every split of the text, fixed-size reads stored and deflated, cancel at a read boundary and retry`, async () => {
    const page = await browser.newPage();
    const off = [];
    page.on("request", (r) => { if (!r.url().startsWith(base)) off.push(r.url()); });
    await page.goto(base + "/");
    const t0 = Date.now();
    const { errors, report } = await page.evaluate(() => window.runChunks());
    const ms = Date.now() - t0;
    assert.deepEqual(errors, []);
    assert.equal(report.split_offsets, report.xml_bytes - 1);
    assert.equal(report.cancels.length, 8);
    assert.deepEqual(off, []);
    console.log(`APPLE-CHUNKS ${JSON.stringify({ browser: BROWSER, version: browser.version(), xml_bytes: report.xml_bytes, split_offsets: report.split_offsets, ms, cancels: report.cancels.map((c) => `${c.kind}/${c.op}@${c.abort_after_read}of${c.of_reads}:${c.source}`) })}`);
    await page.close();
  });
}
