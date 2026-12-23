# REL-005 (#29) render spike: results and decision inputs

Status: **partial**. Everything that can run without staging has run. The
Browser Run, R2 and Workflow measurements wait for REL-002 (#23); the runner,
the Worker and their contract tests are ready for them. D10 is **not signed**:
that is the owner's call (REL-004b #26), made after the staging run.

All inputs are synthetic: `synthetic-01` and `synthetic-02` are 600 seeded
points (`workers/api/test/fixtures/engine/synthetic.mjs`, written to
`workers/render-spike/fixtures/` by `tools/gen_fixtures.mjs`). Raw numbers are
in `rel-005/local-results.json`.

## What was built

| Piece | Where | Purpose |
|---|---|---|
| `renderFixed` | engine v1, `workers/api/client/engine/v1/` (REL-304 #35, PR #127) | DPR never read; one 1200 × 1600 logical space; fixed 1/30 s step; seed from recipe bytes |
| render page | `workers/render-spike/page/render.ts` → `src/page.generated.mjs` | engine + both fixtures inlined; only a fixture id crosses the browser connection |
| local runner | `workers/render-spike/tools/local_run.mjs` | N consecutive full-size renders in a fresh page each, timing, file and pixel SHA-256, browser version, parallelism |
| spike Worker | `workers/render-spike/src/` | `POST /spike/render`, `PUT /spike/upload/:run/:n`, `GET /spike/report/:run`, `/spike/render-page/`; staging only, no production env |
| presign | `workers/render-spike/src/presign.mjs` | SigV4 query presign for the R2 S3 endpoint; matches AWS's published test vector |
| PNG tools | `tools/png_chunks.mjs`, `tools/png_master.mjs` | chunk listing; decode, pixel hash, RGBA → RGB master with sRGB + pHYs |
| comparison | `workers/render-spike/test/compare.browser.test.mjs` | each browser at 900 × 1200 vs the downscaled master; 01 vs 02 must fail |

## Results (local, Chromium 158.0.8127.88 headless, 4 vCPU container, software GL)

### 20 consecutive full-size renders: `synthetic-01`, `flow`, 3600 × 4800, capture 12.0 s (360 steps)

| Measure | Value |
|---|---|
| renders that returned | **20 / 20**, no close reason |
| distinct pixel hashes | **1** (`934bfbe7…71eb3`) |
| distinct file hashes | **1** (`fd817090…bcfe`) |
| pixel hash from the PNG decoded in node = hash of `getImageData` in the page | yes, all 20 |
| wall time per render (fresh page, render, PNG encode, transfer) | median **9.36 s**, p95 **10.33 s** |
| of which drawing | ~6.9 s |
| PNG size | 12.1 MB (RGBA, 8-bit) |
| 2 in parallel (4 renders) | median 9.1 s, p95 10.8 s, 21.9 s total |
| 4 in parallel (4 renders) | median 9.2 s, p95 11.2 s, 11.8 s total |

Inside one browser build the output is **bit-identical** across 20 runs,
across fresh pages, and between a live player and a direct render (REL-304
tests). The 32 MiB browser-control message cap matters: a 12 MB PNG is about
16 MB in base64, so the Worker path makes the page upload the bytes itself
(`uploadLast`) and never returns them through `page.evaluate`.

### Cross-browser comparison (`test/compare.browser.test.mjs`)

The same recipe at 900 × 1200 is compared with the 3600 × 4800 Chromium master,
box-downscaled. `diff_ratio` is the share of pixels whose largest channel
difference is more than 16/255.

| style | vs master @900×1200 (max) | vs master @300×400 | 01 vs 02 @300×400 |
|---|---|---|---|
| flow | 0.0304 (85) | 0.0019 | 0.772 |
| pigment | 0.0005 (44) | 0.0000 | 0.435 |
| diffuse | 0.0000 (20) | 0.0000 | 0.916 |
| light | 0.0000 (11) | 0.0000 | 0.662 |
| geo | 0.0091 (50) | 0.0009 | 0.518 |
| type | 0.0057 (56) | 0.0000 | 0.310 |

**All three browsers, 2026-12-22** ([run 51063313465](https://github.com/GeneratedArt/platform/actions/runs/51063313465),
`353d952`): engine tests 18 of 18 and this comparison 4 of 4, no skips, in Chromium, Firefox and
WebKit. The browsers are Playwright's builds. Real Safari has not been run.

WebKit `flow` first differed from the master by 0.61. The cause was WebKit's accelerated canvas.
The owner chose option B on 2026-12-10: the engine asks for a CPU-backed 2D context
(`willReadFrequently: true`) and stays at `1.0.0`. WebKit `flow` is now at 0.0019. Chromium and
Firefox pixels did not change, and no threshold was changed.

### Device independence (REL-304 tests, Chromium)

`diff_ratio` is measured at 300 × 400 between 600×800@1x, 1200×1600@2x and a
390 px viewport @3x. The worst case is `flow` at 0.0049, and every other style
is ≤ 0.0032. With `fillText`, the `type` painter measured **0.040**, which fails.
Drawing the digits as vector strokes brought it to **0.0007**, so `type` stays in
1.0.0 without loosening the threshold.

### File inspection (`png_chunks.mjs`)

| File | Chunks |
|---|---|
| Chromium `toBlob` output | `IHDR` (3600 × 4800, 8-bit, colour type 6 RGBA), `IDAT` × 2951, `IEND`. **No `sRGB`, `iCCP`, `gAMA` or `pHYs`; no text chunks.** |
| after `png_master.mjs` | `IHDR` (colour type 2 RGB), `sRGB` (perceptual), `pHYs` 11811 ppm = 300 dpi, one `IDAT`, `IEND`; 9.19 MB; **decoded pixels unchanged** (0 translucent pixels, same pixel hash) |
| Browser Run | not run (needs staging) |

## Proposals for the owner and for REL-304, REL-306 and REL-307

1. **Reproducibility contract (one sentence):** *the stored, verified master is
   canonical and is never re-rendered for an order; re-rendering a recipe
   reproduces the same pixels only on the same browser build, and across
   browsers and sizes it matches within `same_max`.* The evidence: bit-identical
   on one build (20/20); within threshold across sizes and DPRs. The Browser Run
   Chromium version is not pinned, so an equal hash across builds is not
   promised.
2. **Thresholds** (`client/engine/thresholds.json`), compared at 300 × 400 with
   channel 16: keep **`same_max = 0.02`** and **`different_min = 0.20`**.
   - Measured same-input worst is 0.0049 (sizes) and 0.0019 (900 × 1200 vs
     master): 4× headroom.
   - Measured different-input minimum is 0.31: 1.5× headroom.
   - At 900 × 1200, `flow` reaches 0.030 against the master (thin strokes
     antialias differently). Comparisons must therefore run at 300 × 400.
3. **Master format for REL-307 (#53):**
   - Format: 8-bit **RGB** PNG (alpha flattened onto paper `#FAFAF7`, which is
     lossless for engine output), **`sRGB` chunk**, **`pHYs` 300 dpi**, no text
     chunks.
   - Size: 3600 × 4800 for the 12 × 16 in / D6 variant. The 30 × 40 cm trim at
     300 dpi is 3543 × 4724; resize only if SUP-5 says the supplier does not.
   - The canvas writes no colour chunk, so the post-processing step
     (`png_master.mjs`) is required.
   - Cross-reference: SUP-5 (grade **B**, `docs/release/claims-register.json`
     on PR #108). Its fallback ("8-bit, sRGB embedded, no baked bleed, 5 mm safe
     area") agrees with this. An ICC profile instead of the `sRGB` chunk is
     open until SUP-5 is re-read.
4. **Upload path:** prefer the **Worker PUT** (one-time token, `PUT
   /spike/upload/:run/:n`). It needs no R2 S3 credentials on the Worker, and
   the Worker hashes the bytes it stores. Presigned PUT is implemented and
   tested as the alternative if Worker request size or time becomes the limit
   (R2 presigned PUT allows up to 5 GiB). **Both paths are implemented; neither
   has run against the EU bucket.**
5. **Capacity (local estimate, to be replaced by staging numbers):** about
   9.4 s of browser time per full-size render, so 100 proofs a month is
   ≈ 16 min and 1,000 is ≈ 2.6 h. Both are inside the 10 browser-hours a month
   in the Paid plan, even if Browser Run is 3× slower than this container.
   2 and 4 in parallel scaled with no failures (4 parallel: 4 renders in
   11.8 s).
6. **D10 recommendation (owner decides):** Browser Run, if the staging run
   reproduces 20/20 with no close reason and a p95 under 2 minutes. Otherwise
   repeat the same 20 in a Container with a pinned Chromium.

## Acceptance checklist (issue #29)

| Item | State |
|---|---|
| 20 × `POST /spike/render` on staging, all 200, report with 20 rows | ⏳ needs REL-002 (#23). Worker built; contract tested with mocks (`npm test`, 9 tests) |
| Upload check both paths, stored sha256 = page sha256, EU bucket | ⏳ staging. Both paths are implemented and tested against an R2 mock; recommendation above |
| Determinism record | ✅ local: 1 distinct pixel hash in 20; contract sentence above |
| Playwright comparison Chromium/Firefox/WebKit, metrics committed, threshold proposed, 01/02 fails clearly | ✅ all three in CI, run 51063313465; real Safari not run |
| Device independence | ✅ Chromium, Firefox and WebKit (REL-304 tests, same run) |
| File inspection, format recommendation, SUP-5 cross-reference | ◐ local Chromium file and master done; the Browser Run file is pending. Masters are always drawn in Chromium, so no Firefox or WebKit file is needed |
| Capacity and cost, Workflow step returns only key and hash | ◐ local estimate only; Workflow run needs staging |
| D10 signed; spike Worker and `spike/` prefix deleted | ⏳ owner decision after the staging run |

## Next runnable step (once #23 resources exist)

```bash
cd workers/render-spike
npm install                      # @cloudflare/puppeteer
npm run build                    # page.generated.mjs
# fill the ids in wrangler.toml [env.staging]; then:
wrangler secret put SPIKE_KEY --env staging
wrangler secret put R2_ACCESS_KEY_ID --env staging      # presigned path only
wrangler secret put R2_SECRET_ACCESS_KEY --env staging  # presigned path only
npm run deploy:staging
for n in $(seq 1 20); do curl -s -X POST "$SPIKE/spike/render" -H "X-Spike-Key: $KEY" \
  -d '{"run":"rel005-a","recipe_id":"synthetic-01","style":"flow","width":3600,"height":4800,"steps":360,"upload":"worker"}'; done
curl -s "$SPIKE/spike/report/rel005-a" -H "X-Spike-Key: $KEY" > docs/release/spikes/rel-005/staging-report.json
```

This spends Browser Run time on the Paid plan, so the authorised person runs it.
