# Sample print checklist · REL-411 (#83) · gate G8

**Prepared only.** The order is a real purchase and is placed by the owner on the
owner's supplier account. Engineering does not order, pay or hold a live supplier key.
The dated record goes in `docs/release/sample-print-YYYY-MM-DD.md`.

## Before ordering (blocked until each is ✅)

- [ ] D6 and D7 signed (#26); SKU for 30 × 40 cm confirmed by a sandbox lookup (SUP-4, #25)
- [ ] File rules read first-party: bleed, sizing mode, colour profile (SUP-5, #25)
- [ ] Artwork file: the master of the fixed-seed synthetic piece, made by the REL-307 (#53) renderer in staging
- [ ] Calibration file: `node scripts/make_calibration_sheet.mjs --variant <id> --out calibration.png` (from `workers/api`; prints its sha256)
- [ ] Copy [`sample-print-template.md`](sample-print-template.md) to `sample-print-YYYY-MM-DD.md` and enter the variant, both sha256 values and the master size
- [ ] Sandbox quote through the REL-502a (#55) client: available, tracked method; response attached
- [ ] Owner writes the trim and scale tolerance into the record **before** measuring
- [ ] Owner approves the spend
- [ ] One sample and one record for **each supplier SKU** the size is sold under, for example EU, UK and US (owner decision, 23 December 2026). Regions with the same SKU share one

## Calibration sheet contents

1 px line on the trim edge · 2 px lines 3 mm and 5 mm inside the trim on all four sides ·
corner marks · two 100 mm bars (horizontal, vertical) · 21-step grey ramp · sRGB primary
and secondary patches · line pairs at 1, 2, 4 px · text at 6, 8, 10 pt.

## Record on arrival

Supplier, API version, SKU, paper · order date, method (dashboard / pipeline), shipping
method, days to delivery · packaging and damage · sheet size in mm · edge-to-line
distance for the 3 mm and 5 mm lines, each side · 1 px trim line visible per side ·
measured length of both 100 mm bars · grey ramp cast (y/n), first and last distinguishable
step · patch comparison against a calibrated screen (Lab if available) · line-pair
sharpness · smallest readable text · what the packing slip and label show (→ #56 copy) ·
photos with a ruler, no address label in frame · outcome (approved / approved with
corrections / rejected), owner name and date.

## After

Check the finished record and both files (size, 8-bit, sRGB, no other metadata, sha256,
measurements against the tolerance):
`node scripts/check_sample_record.mjs <record> --artwork <file> --calibration <file>`.

Approved: `./scripts/approve_sample.sh --env <env> --variant <id> --record <record> --yes`
approves the supplier SKU in the record (`sample_approvals`) and prints which regions still
have no approved sample; those stay off sale. It refuses a record that does not match the
variant's paper and master size, one of its supplier SKUs, and the sheet that SKU is sold as
(a 12 × 16 in print is 305 x 406). Production runs with
`REQUIRE_SAMPLE_APPROVAL=1`; the production config check refuses open checkout without it.
Changing the paper or size afterwards takes every approval of the size away; changing a
region's supplier SKU closes that region. To take approvals back by hand, use `--revoke`,
with `--sku` for one product. Corrections: link the
changed values in #53, #54 or the catalogue, then a second sample or a written waiver.
