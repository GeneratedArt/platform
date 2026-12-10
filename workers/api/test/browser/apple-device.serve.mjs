// REL-209b (#75, #51, #30): serves the real import panel and the real Apple export Worker, with
// synthetic archives to download, to a phone or computer on the owner's local network, for the
// manual device checklist in docs/release/spikes/REL-209b-apple-parser-runs.md. Not shipped, not a
// test (no .test. in the name). Every archive is generated here, synthetic, and deleted on exit.
// The page makes no request except to this server (CSP connect-src 'self').
//
//   cd workers/api && node test/browser/apple-device.serve.mjs [--port 8209] [--big-mb 1536]
//
// Then open the printed http://<computer's LAN address>:<port>/ on the phone (same Wi-Fi).
// Stop with Ctrl-C; the temp folder is removed.
import { createServer } from "node:http";
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "..", "..");
const repo = resolve(api, "..", "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const PORT = arg("--port", 8209);
const BIG_MB = arg("--big-mb", 1536);
const MB = 1024 * 1024;
const G = await import(join(repo, "scripts/fixtures/apple-export-fixture.mjs"));
const bundle = async (entry) => (await build({ entryPoints: [entry], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;

const dir = mkdtempSync(join(tmpdir(), "ga-apple-device-"));
const cleanup = () => { rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);

console.log(`writing synthetic archives to ${dir} (the ${BIG_MB} MB one takes a minute)…`);
const files = {
  "export.zip": (await G.writeAppleFixture(join(dir, "export.zip"), { records: 3000 })).path,
  [`export-${BIG_MB}mb.zip`]: (await G.writeAppleFixture(join(dir, "export-big.zip"), { xmlBytes: BIG_MB * MB, store: true })).path,
  "export-empty.zip": (await G.writeZip(join(dir, "export-empty.zip"), [
    { name: "apple_health_export/", dir: true },
    { name: "apple_health_export/export.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_GB">\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic" unit="count" value="12" startDate="2031-01-01 07:00:00 +0000" endDate="2031-01-01 07:01:00 +0000"/>\n</HealthData>\n` },
  ])).path,
  "photos.zip": (await G.writeZip(join(dir, "photos.zip"), [{ name: "notes.txt", data: "synthetic" }])).path,
};
const small = readFileSync(files["export.zip"]);
writeFileSync((files["export-cut.zip"] = join(dir, "export-cut.zip")), small.subarray(0, Math.floor(small.length * 0.6)));

const page = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Apple import, device check (synthetic)</title><link rel="stylesheet" href="/ui.css"><link rel="stylesheet" href="/picker.css">
<style>.dev{font:14px/1.4 system-ui;margin:1rem 0;padding:.75rem;border:1px dashed #888}.dev a{display:block;margin:.25rem 0}.dev pre{white-space:pre-wrap;font-size:12px}</style></head>
<body class="ga-page"><main class="ga-wrap">
<section class="dev"><b>Device check, synthetic archives only.</b> Tap a file to save it to Files, then choose it below.
${Object.keys(files).map((n) => `<a href="/f/${n}" download="${n}">${n} (${(statSync(files[n]).size / MB).toFixed(1)} MB)</a>`).join("")}
<button type="button" id="kept">What does this page keep?</button><pre id="out"></pre></section>
<div id="import"></div><div id="picker"></div></main>
<script src="/h.js"></script><script src="/mount.js"></script></body></html>`;
const mount = `(() => {
  const phone = matchMedia("(pointer: coarse)").matches || /[?&]phone=1/.test(location.search);
  const out = document.getElementById("out");
  const log = (s) => { out.textContent += s + "\\n"; };
  log("phone limits: " + phone + " · in-flight marker on load: " + sessionStorage.getItem("ga.apple.inflight"));
  let t0 = 0;
  document.addEventListener("change", (e) => { if (e.target.type === "file") { t0 = performance.now(); log("chosen: " + (e.target.files[0]?.size ?? 0) + " bytes"); } }, true);
  new MutationObserver(() => { if (t0 && document.querySelector("[data-apple-windows]")) { log("window list after " + Math.round(performance.now() - t0) + " ms"); t0 = 0; } }).observe(document.body, { childList: true, subtree: true });
  const client = new GA.ImportClient("/w.js");
  GA.mountImportPanel(document.getElementById("import"), { client, phone, deviceZone: Intl.DateTimeFormat().resolvedOptions().timeZone, onSeries: (series, line) => {
    const { candidates, dropped } = GA.segmentWindows(series);
    GA.mountPicker(document.getElementById("picker"), { source_class: "import", source_line: line, candidates, status: "ok", dropped_runs: dropped }, { series, locale: "en-GB", deviceZone: Intl.DateTimeFormat().resolvedOptions().timeZone, emit: () => {}, onContinue: () => {} });
  } });
  document.getElementById("kept").onclick = async () => log(JSON.stringify({
    session: Object.keys(sessionStorage), local: Object.keys(localStorage),
    idb: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : "n/a",
    caches: self.caches ? await caches.keys() : "n/a",
  }));
})();`;
const routes = {
  "/": ["text/html", page],
  "/h.js": ["text/javascript", await bundle(join(here, "harness.ts"))],
  "/mount.js": ["text/javascript", mount],
  "/w.js": ["text/javascript", await bundle(join(api, "client/import/worker.ts"))],
  "/assets/js/ga-apple-worker.js": ["text/javascript", await bundle(join(api, "client/import/apple/worker.ts"))],
  "/ui.css": ["text/css", readFileSync(join(repo, "assets/css/ga-ui.css"), "utf8")],
  "/picker.css": ["text/css", readFileSync(join(repo, "assets/css/ga-window-picker.css"), "utf8")],
};
const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'";
createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (req.method !== "GET") { res.writeHead(405); res.end(); return; }
  const f = path.startsWith("/f/") ? files[decodeURIComponent(path.slice(3))] : null;
  if (f) {
    res.writeHead(200, { "content-type": "application/zip", "content-length": statSync(f).size, "cache-control": "no-store" });
    createReadStream(f).pipe(res);
    return;
  }
  const r = routes[path];
  if (!r) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": r[0], "cache-control": "no-store", "content-security-policy": CSP });
  res.end(r[1]);
}).listen(PORT, "0.0.0.0", () => {
  const lan = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
  console.log(`serving on ${["127.0.0.1", ...lan].map((h) => `http://${h}:${PORT}/`).join("  ")}`);
});
