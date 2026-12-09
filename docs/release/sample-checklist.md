# Sample print checklist · REL-411 (#83) · gate G8

**Prepared only.** The order is a real purchase and is placed by the owner on the
owner's supplier account. Engineering does not order, pay or hold a live supplier key.
The dated record goes in `docs/release/sample-print-YYYY-MM-DD.md`.

## Before ordering (blocked until each is ✅)

- [ ] D6 and D7 signed (#26); SKU for 30 × 40 cm confirmed by a sandbox lookup (SUP-4, #25)
- [ ] File rules read first-party: bleed, sizing mode, colour profile (SUP-5, #25)
- [ ] Two masters produced by the REL-307 (#53) renderer in staging: the fixed-seed synthetic piece and the calibration sheet; sha256 of both noted
- [ ] File check: 3600 × 4800 px, 8-bit, sRGB embedded, no other metadata, no baked bleed
- [ ] Sandbox quote through the REL-502a (#55) client: available, tracked method; response attached
- [ ] Owner writes the trim and scale tolerance into the record **before** measuring
- [ ] Owner approves the spend

## Calibration sheet contents

1 px line on the trim edge · lines 3 mm and 5 mm inside the trim on all four sides ·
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

Approved: `approve_sample.sh --env <env>` sets `variants.sample_approved_at` and
`sample_record`; production runs with `REQUIRE_SAMPLE_APPROVAL=1`. Corrections: link the
changed values in #53, #54 or the catalogue, then a second sample or a written waiver.
