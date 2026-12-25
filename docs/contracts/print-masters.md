# Print masters contract (REL-307 #53)

Owner: S05. Readers: S07 (quotes, orders, supplier hand-off), S02 (Browser Run bindings).

## What a master is

One stored PNG per `(piece_id, variant_id, crop_hash, engine_version)` in the consumer
database table `master_renders` (migration `0009`). It is canonical: an order copies
these bytes and never re-renders.

A master is `ready` only after the **stored** object was read back and passed
`verifyMasterStream` (`workers/api/src/masters/verify.ts`):

- PNG, IHDR first, exactly `variants.master_px_w × master_px_h`, 8-bit, RGB or RGBA
- `sRGB` or `iCCP` before the first `IDAT`
- chunks only from IHDR, sRGB, iCCP, gAMA, cHRM, pHYs, IDAT, IEND; nothing after IEND

`sha256` and `bytes` on the row are those of the verified stored file.

## API (owner only, kept own-data pieces only)

| Route | Result |
|---|---|
| `POST /v1/pieces/:id/masters` `{variant_id, crop?}` | 202 queued (200 when the same master exists); 422 `sample_not_orderable`; 400 `invalid_variant` / `invalid_crop`; 409 `render_in_progress`; 429 `rate_limited`; 503 `renderer_unconfigured` / `catalogue_unavailable` |
| `GET /v1/pieces/:id/masters/:mid` | `state`, size; `sha256`, `bytes` and `preview_url` when ready; `error_code` when failed; `queued_ahead` when queued |
| `GET /v1/pieces/:id/masters/:mid/preview` | ≤ 1200 px PNG of a ready master |

`crop` is `{x, y, scale}` in thousandths of the artwork: integers, `1000 ≤ scale ≤ 4000`,
`0 ≤ x, y ≤ scale − 1000`. Omitted means the identity `{x: 0, y: 0, scale: 1000}`.

## For S07

- Read `variants (id, master_px_w, master_px_h, active)` from your `0030_catalog`; no other column is used.
- At order time call `copyMasterToOrdered(env, masterId, orderId)` (`src/masters/service.ts`).
  It copies `masters/draft/{piece}/{id}.png` to `masters/ordered/{order_id}/{id}.png`
  and throws `master_hash_mismatch` if the bytes it read do not match `sha256`.
- Deleting a piece removes its rows and draft objects; ordered copies stay with the order.

## Fixtures

`workers/api/test/masters.test.mjs` holds the reproducibility fixture (full-size
3600×4800 mock master, identical hash on repeat, different hash for a different crop)
and one mismatch fixture per verifier code: `wrong_size`, `wrong_depth`,
`wrong_colour_type`, `no_srgb`, `forbidden_chunk` (tEXt, eXIf), `trailing_bytes`,
`truncated`, `not_png`, `no_ihdr`. `test/fixtures/masters/variants.sql` is the
cut-down catalogue stand-in.

## The renderer

`src/masters/browser.ts` opens `/engine/ref/` in Browser Run and draws the piece there with engine
1.0.0. It exists only when `BROWSER`, `SITE_ORIGIN`, `CONSUMER_BUCKET` and `PIECE_KEY_V1` are all
set; otherwise requests return 503. The staging config binds
them except the key, which is a secret; staging itself is not created yet. Production binds none.

- The recipe goes in and the file comes out over the browser connection. Neither is in a URL, and
  the page sends nothing. So there is no `/v1/render/input` route, render token or upload route;
  `render_token_hash` and `token_used_at` stay unused. This replaces the token design in #53.
- The file is read back in 6 MiB parts (one message may hold 32 MiB) and checked against the
  SHA-256 the page computed. Then the stored object is verified as above.
- The crop view: at `{x, y, scale}` the artwork is `scale/1000` sheets wide and the sheet's corner
  is `x/1000`, `y/1000` sheets into it, as the proof page draws it.
- The minute cron runs one queued render per tick, so a render can wait up to a minute, and a
  failed attempt is retried a minute later. Three attempts, then `failed`. Four at once at most.
- Failed at once, without a browser: `aspect_unsupported` (the engine draws 3:4 only),
  `recipe_missing`, `engine_unsupported`.
- A piece deleted during its render leaves no master object.
- `GET …/masters/:mid` adds `queued_ahead` while a render is queued.

Local Chromium, 3600 × 4800: flow 9 s, pigment 9 s, geo 7 s, type 17 s, diffuse 39 s, light 60 s;
files 0.3 to 14.5 MB. Browser Run's own times are not measured (REL-005 #29).

On staging it works once staging exists (`docs/release/environments.md`), `PIECE_KEY_V1` is set as
a secret and `MASTER_RENDER_MOCK` is unset. The page is opened without credentials, so
`/engine/ref/` must stay reachable if staging goes behind Cloudflare Access. The owner approved 20
full-size renders there (#29, 2026-12-23). Production needs decision D10 first.

Tests: `test/masters.renderer.test.mjs` (fake browser) and
`test/browser/masters.render.test.mjs` (real browser; `MASTER_FULL=1` adds full size).

# Proofs contract (REL-308 #54)

Table `proofs` (migration `0010`). One row per `(piece, variant, crop_hash, engine_version)`,
tied to exactly one master (`UNIQUE(master_id)`). `version` counts from 1 per piece and variant.

| Column for S07 | Meaning |
|---|---|
| `id`, `piece_id`, `account_id`, `variant_id` | identity; frozen by trigger `proofs_frozen_columns` |
| `approved_at` | set once, by `POST …/proofs/:pid/approve {acknowledged:true}` |
| `master_id`, `master_key`, `master_sha256`, `renderer_version` | the verified master; the last three are copied from `master_renders` at approval |
| `ack_text_version` | version of the acknowledgement wording (counsel, #27) |

Rules for S07 (quotes #57, orders #59):

- Quote only a proof with `approved_at IS NOT NULL` and join `pieces` with `status = 'kept' AND is_sample = 0`;
  also call `assertOrderable`.
- An approved row never changes (trigger `proofs_no_update_after_approval`), so `master_sha256` is
  safe to snapshot into `order_snapshots`. Pass `master_id` to `copyMasterToOrdered`; it re-checks the hash.
- A newer proof does not invalidate an older approved one; the quote names the exact proof id.
- Deleting a piece deletes its proofs (cascade). Orders keep their own snapshot.

Routes: `POST /v1/pieces/:id/proofs`, `GET /v1/pieces/:id/proofs`, `GET …/proofs/:pid`,
`GET …/proofs/:pid/preview`, `POST …/proofs/:pid/approve`. `PROOFS_ENABLED=1` opens create and approve.
Fixtures: `workers/api/test/proofs.test.mjs`.
