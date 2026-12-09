# Release journey designs

Designs for the release plan tracked in [#101](https://github.com/GeneratedArt/platform/issues/101): a first-time visitor connects a wearable or imports a file, chooses one window of data, makes and keeps an artwork, orders one print without a wallet, and follows delivery. Every board shows one synthetic artwork; no real health data, names, ids or prices appear.

These are design references, not production code. Build the screens in the site's own stack (Jekyll templates and the TypeScript client in `workers/api/client/`), in the order the issues give. Each board caption reads **issue · route · API contract**.

## What is here

| Path | What it is |
|---|---|
| `screens/A-1440/` | Sheet A: the happy path at 1440 px, one image per board |
| `screens/B-390-320/` | Sheet B: the same path at 390 px, plus a 320 px narrow-phone check |
| `screens/C-recovery/` | Sheet C: recovery and blocked states beside each happy path; keyboard order, focus return and reduced-motion tables |
| `HANDOFF.md` | Screens per page with states, copy, interactions, tokens and the retire list |
| `SPEC.md` | Implementation brief: architecture, routes, tables, guards, migrations, phasing |
| `ISSUES.md` | Full text of every `REL-nnn` issue (the GitHub issues hold the same text, with links) |
| `pages/` | Source design pages (`.dc.html`) for the design tool. `support.js` is the design tool's prototype runtime; `release-kit.js` and `bioart.js` draw the boards. Never port them into the site |

`HANDOFF.md` says the design files "sit one level up"; in this repository they are in `pages/`.

Screens were captured from the design project on 2026-12-09 in the design viewer (Chromium). Web fonts may differ slightly from production.

## Decisions still open
The boards assume the recommended defaults in [REL-004b](https://github.com/GeneratedArt/platform/issues/26) (D1–D16). A separate Journey prototype in the design project differs on four points the owner decides there: first product (pendant or print), where data travels (server relay or browser-direct), what is saved (seed and PNG, or a unitless recipe), and the payment surface (a card field in our page, or the payment provider's hosted page).

## Sheet A · happy path at 1440

| Board | Issue · route · contract |
|---|---|
| [01 · entry · choose how to begin](screens/A-1440/00.png) | [REL-106](https://github.com/GeneratedArt/platform/issues/48) · /make/ · none |
| [02 · consent · read one window from a wearable](screens/A-1440/01.png) | [REL-302](https://github.com/GeneratedArt/platform/issues/44) · /make/ · POST /v1/consents |
| [03 · leaving · handing over to the provider sign-in](screens/A-1440/02.png) | [REL-203](https://github.com/GeneratedArt/platform/issues/70) · /make/ · GET /v1/connect/:provider/start |
| [04 · returning · granted](screens/A-1440/03.png) | [REL-205](https://github.com/GeneratedArt/platform/issues/72) · /make/ · GET /v1/connect/:provider/callback, POST /v1/connect/:provider/token |
| [05 · windows · choose one window](screens/A-1440/04.png) | [REL-206](https://github.com/GeneratedArt/platform/issues/50), [REL-204](https://github.com/GeneratedArt/platform/issues/71) · /make/ · none |
| [06 · render · the piece drawing](screens/A-1440/05.png) | [REL-304](https://github.com/GeneratedArt/platform/issues/35) · /make/ · none |
| [07 · keep · what is stored, consent, email](screens/A-1440/06.png) | [REL-102](https://github.com/GeneratedArt/platform/issues/42), [REL-302](https://github.com/GeneratedArt/platform/issues/44) · /make/ · POST /v1/session/guest, POST /v1/consents |
| [08 · code · the 6-digit code](screens/A-1440/07.png) | [REL-103](https://github.com/GeneratedArt/platform/issues/43) · /account/ · POST /v1/auth/email/start, POST /v1/auth/email/verify |
| [09 · kept · your piece is kept](screens/A-1440/08.png) | [REL-303](https://github.com/GeneratedArt/platform/issues/45), [REL-305](https://github.com/GeneratedArt/platform/issues/46) · /pieces/view/ · none |
| [10 · option · one print](screens/A-1440/09.png) | [REL-401](https://github.com/GeneratedArt/platform/issues/36) · /pieces/proof/ · GET /v1/catalog |
| [11 · placement · the artwork on the 3:4 sheet](screens/A-1440/10.png) | [REL-308](https://github.com/GeneratedArt/platform/issues/54) · /pieces/proof/ · none |
| [12 · proof · ready](screens/A-1440/11.png) | [REL-307](https://github.com/GeneratedArt/platform/issues/53), [REL-308](https://github.com/GeneratedArt/platform/issues/54) · /pieces/proof/ · POST /v1/pieces/:id/proofs, POST …/proofs/:pid/approve |
| [13 · details · contact and delivery](screens/A-1440/12.png) | [REL-402](https://github.com/GeneratedArt/platform/issues/57), [REL-408](https://github.com/GeneratedArt/platform/issues/56) · /checkout/ · POST /v1/quotes |
| [14 · quote · order summary](screens/A-1440/13.png) | [REL-402](https://github.com/GeneratedArt/platform/issues/57) · /checkout/ · none |
| [15 · handoff · leaving for the payment provider](screens/A-1440/14.png) | [REL-403](https://github.com/GeneratedArt/platform/issues/59) · /checkout/ · POST /v1/orders |
| [16 · returned · paid](screens/A-1440/15.png) | [REL-403](https://github.com/GeneratedArt/platform/issues/59), [REL-404](https://github.com/GeneratedArt/platform/issues/60) · /checkout/return/ · GET /v1/orders/:id |
| [17 · receipt · the durable receipt](screens/A-1440/16.png) | [REL-405](https://github.com/GeneratedArt/platform/issues/65) · /orders/view/ · none |
| [18 · order · shipped](screens/A-1440/17.png) | [REL-504](https://github.com/GeneratedArt/platform/issues/68), [REL-406](https://github.com/GeneratedArt/platform/issues/66), [REL-410](https://github.com/GeneratedArt/platform/issues/61), [REL-506a](https://github.com/GeneratedArt/platform/issues/67) · /orders/view/ · GET /v1/orders/:id |
| [19 · order · delivered](screens/A-1440/18.png) | [REL-504](https://github.com/GeneratedArt/platform/issues/68), [REL-406](https://github.com/GeneratedArt/platform/issues/66), [REL-410](https://github.com/GeneratedArt/platform/issues/61), [REL-506a](https://github.com/GeneratedArt/platform/issues/67) · /orders/view/ · GET /v1/orders/:id |
| [20 · entry · the same first screen](screens/A-1440/19.png) | [REL-106](https://github.com/GeneratedArt/platform/issues/48) · /make/ · none |
| [21 · import · reading the file](screens/A-1440/20.png) | [REL-208](https://github.com/GeneratedArt/platform/issues/51), [REL-209b](https://github.com/GeneratedArt/platform/issues/75) · /make/ · none |
| [22 · windows · choose one window](screens/A-1440/21.png) | [REL-206](https://github.com/GeneratedArt/platform/issues/50), [REL-204](https://github.com/GeneratedArt/platform/issues/71) · /make/ · none |
| [onward · by reference](screens/A-1440/22.png) | — |

## Sheet B · 390 and 320

| Board | Issue · route · contract |
|---|---|
| [01 · B1 entry](screens/B-390-320/00.png) | — |
| [02 · B2 consent](screens/B-390-320/01.png) | — |
| [03 · B2 leaving](screens/B-390-320/02.png) | — |
| [04 · B2 returning · granted](screens/B-390-320/03.png) | — |
| [05 · B2 windows](screens/B-390-320/04.png) | — |
| [06 · B3 render](screens/B-390-320/05.png) | — |
| [07 · B1 keep](screens/B-390-320/06.png) | — |
| [08 · B1 code](screens/B-390-320/07.png) | — |
| [09 · B3 kept](screens/B-390-320/08.png) | — |
| [10 · B4 option](screens/B-390-320/09.png) | — |
| [11 · B4 placement](screens/B-390-320/10.png) | — |
| [12 · B4 proof · ready](screens/B-390-320/11.png) | — |
| [13 · B4 details](screens/B-390-320/12.png) | — |
| [14 · B4 quote](screens/B-390-320/13.png) | — |
| [15 · B4 handoff](screens/B-390-320/14.png) | — |
| [16 · B4 returned · paid](screens/B-390-320/15.png) | — |
| [17 · B4 receipt](screens/B-390-320/16.png) | — |
| [18 · B5 order · shipped](screens/B-390-320/17.png) | — |
| [19 · B5 order · delivered](screens/B-390-320/18.png) | — |
| [20 · B2 import · progress](screens/B-390-320/19.png) | — |
| [21 · B2 windows](screens/B-390-320/20.png) | — |
| [22 · B4 details](screens/B-390-320/21.png) | — |
| [23 · B4 quote](screens/B-390-320/22.png) | — |
| [24 · B5 order · shipped](screens/B-390-320/23.png) | — |
| [25 · B1 privacy](screens/B-390-320/24.png) | — |
| [26 · B1 code](screens/B-390-320/25.png) | — |
| [page splits, card grids, key and value rows and the address form become one column; the order keeps a 96 px picture beside its title (boards 21–26)       ✓](screens/B-390-320/26.png) | — |

## Sheet C · recovery, keyboard, motion

| Board | Issue · route · contract |
|---|---|
| [01 · example guard](screens/C-recovery/00.png) | [REL-106](https://github.com/GeneratedArt/platform/issues/48) · /make/ · none; [REL-106](https://github.com/GeneratedArt/platform/issues/48) · /make/ · POST /v1/pieces refuses a sample |
| [02 · consent declined](screens/C-recovery/01.png) | [REL-302](https://github.com/GeneratedArt/platform/issues/44) · /make/ · POST /v1/consents |
| [03 · invite-only](screens/C-recovery/02.png) | [REL-203](https://github.com/GeneratedArt/platform/issues/70) · /make/ · GET /v1/connect/:provider/start; [REL-205](https://github.com/GeneratedArt/platform/issues/72) · /make/ · none |
| [04 · denied, error, expired](screens/C-recovery/03.png) | [REL-205](https://github.com/GeneratedArt/platform/issues/72) · /make/ · GET /v1/connect/:provider/callback, POST /v1/connect/:provider/token |
| [05 · partial grant](screens/C-recovery/04.png) | [REL-205](https://github.com/GeneratedArt/platform/issues/72) · /make/ · GET /v1/connect/:provider/callback, POST /v1/connect/:provider/token |
| [06 · no device, empty, partial, stale, timezone](screens/C-recovery/05.png) | [REL-206](https://github.com/GeneratedArt/platform/issues/50), [REL-204](https://github.com/GeneratedArt/platform/issues/71) · /make/ · none |
| [07 · import errors](screens/C-recovery/06.png) | [REL-208](https://github.com/GeneratedArt/platform/issues/51), [REL-209b](https://github.com/GeneratedArt/platform/issues/75) · /make/ · none |
| [08 · save failed and offline](screens/C-recovery/07.png) | [REL-305](https://github.com/GeneratedArt/platform/issues/46) · /make/ · POST /v1/pieces |
| [09 · proof failed and changed](screens/C-recovery/08.png) | [REL-307](https://github.com/GeneratedArt/platform/issues/53), [REL-308](https://github.com/GeneratedArt/platform/issues/54) · /pieces/proof/ · POST /v1/pieces/:id/proofs, POST …/proofs/:pid/approve |
| [10 · address errors and unshippable](screens/C-recovery/09.png) | [REL-402](https://github.com/GeneratedArt/platform/issues/57), [REL-408](https://github.com/GeneratedArt/platform/issues/56) · /checkout/ · POST /v1/quotes |
| [11 · quote expired](screens/C-recovery/10.png) | [REL-402](https://github.com/GeneratedArt/platform/issues/57) · /checkout/ · none |
| [12 · pending, declined, expired, abandoned](screens/C-recovery/11.png) | [REL-403](https://github.com/GeneratedArt/platform/issues/59), [REL-404](https://github.com/GeneratedArt/platform/issues/60) · /checkout/return/ · GET /v1/orders/:id |
| [13 · needs attention, reprint, cancel refused](screens/C-recovery/12.png) | [REL-504](https://github.com/GeneratedArt/platform/issues/68), [REL-406](https://github.com/GeneratedArt/platform/issues/66), [REL-410](https://github.com/GeneratedArt/platform/issues/61), [REL-506a](https://github.com/GeneratedArt/platform/issues/67) · /orders/view/ · GET /v1/orders/:id; [REL-406](https://github.com/GeneratedArt/platform/issues/66) · /orders/view/ · POST /v1/orders/:id/cancel |
| [14 · refund pending, refunded, refund failed](screens/C-recovery/13.png) | [REL-504](https://github.com/GeneratedArt/platform/issues/68), [REL-406](https://github.com/GeneratedArt/platform/issues/66), [REL-410](https://github.com/GeneratedArt/platform/issues/61), [REL-506a](https://github.com/GeneratedArt/platform/issues/67) · /orders/view/ · GET /v1/orders/:id |
| [15 · delete piece and delete account with a live order](screens/C-recovery/14.png) | [REL-305](https://github.com/GeneratedArt/platform/issues/46), [REL-309](https://github.com/GeneratedArt/platform/issues/77) · /pieces/view/ · DELETE /v1/pieces/:id; [REL-109](https://github.com/GeneratedArt/platform/issues/47), [REL-309](https://github.com/GeneratedArt/platform/issues/77) · /account/privacy/ · GET /v1/consents, POST /v1/consents/:id/withdraw, DELETE /v1/account |
| [16 · operations forbidden](screens/C-recovery/15.png) | [REL-509](https://github.com/GeneratedArt/platform/issues/76) · /admin/orders/view/ · POST /v1/admin/orders/:id/actions |
| [17 · sign-in code: wrong, expired, locked](screens/C-recovery/16.png) | [REL-103](https://github.com/GeneratedArt/platform/issues/43) · /account/ · POST /v1/auth/email/start, POST /v1/auth/email/verify |
| [18 · keyboard order](screens/C-recovery/17.png) | [REL-602](https://github.com/GeneratedArt/platform/issues/38) · the prototype footer buttons come after the last stop of every screen and are not part of the product · the pages draw no skip link; [REL-602](https://github.com/GeneratedArt/platform/issues/38) asks for a visible one as the first stop of the built site |
| [19 · focus return](screens/C-recovery/18.png) | [REL-602](https://github.com/GeneratedArt/platform/issues/38) · a named target that is not a control (a heading, a card, a notice) carries tabindex -1 · return from the provider is [REL-205](https://github.com/GeneratedArt/platform/issues/72), return from payment is [REL-403](https://github.com/GeneratedArt/platform/issues/59) and [REL-404](https://github.com/GeneratedArt/platform/issues/60) |
| [20 · reduced motion](screens/C-recovery/19.png) | [REL-304](https://github.com/GeneratedArt/platform/issues/35) · /make/ · none |
