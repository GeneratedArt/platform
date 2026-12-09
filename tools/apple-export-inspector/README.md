# Apple Health export structure inspector (offline)

One self-contained page, `index.html`, for REL-209a (#30). It reads a Health app export on the owner's own device and produces a **structure-only** report. The report holds entry-name patterns with digits masked, size and count bands, element and attribute names, unit strings, sleep category values and time-format masks. It never holds a value, a date, a source or device name, or free text.

- No network: the page's CSP is `default-src 'none'; connect-src 'none'`. There is no external script, style, font or image.
- How it reads: it reads the ZIP central directory with `Blob.slice` (zip64 aware), inflates the export entry with `DecompressionStream('deflate-raw')` as a stream, and tokenises the XML as a stream. Memory stays bounded. One known limit: heart-rate minute buckets are capped at 2 million keys. Past the cap, the density comparison is reported as not computed.
- Procedure for the owner: `docs/release/spikes/REL-209a-apple-export.md`.
- Tests: `node --test scripts/test/apple-inspector.test.mjs` (core, in Node) and `node --test scripts/test/apple-inspector.browser.test.mjs` (Chromium; needs the `playwright` package).

Not for site visitors: `_config.yml` excludes `tools` from the Jekyll build.
