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
| `GET /v1/pieces/:id/masters/:mid` | `state`, size; `sha256`, `bytes` and `preview_url` when ready; `error_code` when failed |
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

## Not yet wired

- The production renderer is the Browser Run page from REL-005 (#29). It needs S02
  bindings, so only the mock (`MASTER_RENDER_MOCK=1`, refused when
  `ENVIRONMENT=production`) exists. Without a renderer, requests return 503.
- The engine's crop view and a render token for the Browser Run page follow with that wiring.
- The reaper runs on the minute cron: stuck after 15 min → requeue, failed after 3 attempts.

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
