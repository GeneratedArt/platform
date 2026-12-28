# Audit check: what the code says

Public version. It keeps every row and every verdict. Some evidence is shorter than in the working copy.

Checked on 25 December 2026 against `origin/main` at `fe3a1259`. Checked again on 27 December 2026 at `819ea7d3`, after #366, #367, #377, #378, #380 and #382 to #385 were merged: the six rows that were waiting for them, the rows whose evidence stands in a changed file, and every line number. Source: a 12-page audit of the site, dated 25 December 2026. Page and row numbers follow it. Every path is in `GeneratedArt/platform`. A third time, also on 27 December, at `3aa146f3`, after #386 was merged: the rows it changes and every line number. Every line number belongs to `3aa146f3`.

## How to read this

- **Still true**: the code on main still shows it. For the audit's design asks (pages 4 to 11) it means that what is asked for is not on main.
- **Fixed on main**: the code on main already does it, or does what the audit asks for. It does not say that the live site serves that code. The number is the merged pull request, where the history shows it.
- **Could not check here**: only the live service, its data or a person can show it.
- **Local render**: main was built with Jekyll and opened in Chromium on this machine, with every request to another host blocked or answered by a stub. No live page was opened.

One background fact for every 404 and error row. The repository's own record of 23 December says that the live service was behind this code (`docs/release/production-state.md:16`). That fits errors like these. It does not prove the cause of any one of them.

## Totals

| Verdict | Rows |
|---|---|
| Still true | 102 |
| Fixed on main | 55 |
| Could not check here | 11 |
| All rows | 168 |

## Page 1: the first release

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 1.1 | Tie the approved print to the exact model release and royalty agreement that produced it | still true | A kept piece stores a style id and an engine version (`workers/api/src/consumer/pieces/handlers.ts:146`). No table holds an artist release or an agreement; the consumer migrations end at `workers/api/migrations-consumer/0052_refund_returned.sql`, the maker ones at `workers/api/migrations/0022_admin_audit_retired_handles.sql` |

## Page 2: service readiness

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 01a | Objects says a print is orderable | still true | `objects/index.html:13` |
| 01b | Home mentions launch | still true | "Ordering opens at launch", `index.html:161` |
| 01c | The draft sale, shipping and returns pages say purchases are closed | still true | One shared notice, "nothing can be bought": `_includes/ga/policy-draft.html:1`; used by `terms/index.html:12`, `shipping/index.html:12`, `returns/index.html:12` |
| 01d | No single availability source across the pages | still true | Page flags in `_data/ga_release.yml:6` drive only account and piece pages; Objects, Home and Make step 5 are fixed text (`make/index.html:190`); the API has its own switches. A start exists: the catalogue answer carries `proofs` (`workers/api/src/catalog/handlers.ts:44`) |
| 01e | Open checkout only for a qualified product, destination and approved terms | fixed on main (#348 for the sample rule) | A quote is refused while checkout is off or the sale terms have no registered text (`workers/api/src/quotes/handlers.ts:141`, `workers/api/src/quotes/handlers.ts:144`), and for a country not sold to (`workers/api/src/quotes/handlers.ts:209`). A variant without an approved sample is not for sale when that rule is on (`workers/api/src/db/catalog.ts:75`) |
| 02a | Home features 50 × 70 cm in oak | still true | `index.html:152` |
| 02b | Make and the draft terms describe 30 × 40 cm unframed | still true | `workers/api/client/make.ts:84`, `terms/index.html:17`. They agree with each other, not with Home |
| 02c | The terms also mention 12 × 16 in, which is 30.48 × 40.64 cm | still true | `terms/index.html:17` |
| 02d | Precise dimensions per variant, and a proof that matches the real trim | still true | One sheet of 300 × 400 mm for the variant (`workers/api/catalog/catalog.staging.json:26`) while its US row is labelled 12 × 16 in (`workers/api/catalog/catalog.staging.json:38`). That is the staging file; there is no production one. The supplier's trimmed size is still awaited (`docs/release/s04-commerce-register.md:36`) |
| 03a | Account failed to load on two visits | could not check here | Cause unknown. What the code shows: a failed answer, or an unreachable service, gives the sentence "Your account could not be loaded" (`workers/api/client/account.ts:491`). Local render: both do |
| 03b | Orders gave a read error | could not check here | Cause unknown. Any answer other than 200, 401, 403, 429 or offline gives this text (`workers/api/client/orders/list.ts:57`). Local render: a 404 does |
| 03c | The separate order lookup form did appear | still true | The form is drawn without asking the API (`workers/api/client/order-lookup.ts:234`); the server can still answer "not open yet" when it is sent (`workers/api/client/order-lookup.ts:67`) |
| 03d | Tell a signed-out visitor from a service failure | fixed on main (#311 Orders, #369 Account) | Orders: `workers/api/client/orders/list.ts:54` against `workers/api/client/orders/list.ts:58`. Account: `workers/api/client/account.ts:488`. The Account check does not cover every setup yet |
| 03e | Offer retry, order lookup and support on Account | still true | The message is text only, "Reload the page to try again", with no button or link (`workers/api/client/account.ts:174`) |
| 03f | Offer retry and order lookup on Orders | fixed on main (#311) | `orders/index.html:30`, `orders/index.html:33`. No support link in that state |
| 03g | Keep the local artwork intact when the account fails | fixed on main | The failed state only replaces the page's own text (`workers/api/client/account.ts:492`); the draft is cleared only when the person asks for it or after an account is deleted (`workers/api/client/consumer/clear-device.ts:10`) |
| 03h | Test the production session contract | could not check here | Needs the live API |
| 04a | Models, Explore and Galleries all showed 404 | could not check here | Cause unknown. Main registers all three routes (`workers/api/src/index.ts:511`, `workers/api/src/index.ts:483`, `workers/api/src/index.ts:440`), so the 404 is not explained by a missing route in this code |
| 04b | Models displays raw JSON | still true | The page prints the technical answer instead of a sentence (`workers/api/client/models.ts:175`). Reproduced in the local render |
| 04c | Briefs showed HTTP 429 | could not check here | Cause unknown. The code on main does not explain a 429 for this list (`workers/api/src/index.ts:478`) |
| 04d | Show a labelled local example during an outage | still true | Explore, Galleries, Briefs and Models only print an error (`workers/api/client/explore.ts:232`, `workers/api/client/galleries.ts:230`, `workers/api/client/briefs.ts:280`) |
| 04e | Tell no results, unavailable and rate limited apart | still true | "No results" has its own words (`workers/api/client/explore.ts:191`); every failure, 429 included, is the same line with a number in it (as 04d). Only Explore offers a retry |
| 05a | Make says wearable access is invite-only | still true | `make/index.html:57`, `make/index.html:60` |
| 05b | Home and the draft health policy say it is closed | still true | `index.html:245`, `privacy/health-data/index.html:33` |
| 05c | How still describes recording voice | fixed on main (#386) | How, Home and "How a piece is made" speak of a file only (`how/index.html:16`, `index.html:245`, `make/how/index.html:17`). Make has no voice path; a test asserts that it is gone (`tests/e2e/make-entry.test.mjs:161`) |
| 05d | Resolve the flags by account and by source | still true | The server does it per account (`workers/api/src/connect/handlers.ts:180`); the words on Home, Make and the policy are fixed text (05a, 05b) |
| 05e | Say which fields each route reads: files | still true | The panel lists the types and says "heart rate and time only" for GPX and TCX (`workers/api/client/make/import-panel.ts:128`). The reader's own field list is longer (`workers/api/client/import/xml.ts:4`), and "How a piece is made" names heart rate and cadence as examples (`make/how/index.html:17`). The three should agree |
| 05f | Say which fields each route reads: the wearable connection | fixed on main (#380) | A reason beside each permission and a "not requested" line: `workers/api/client/connect/leaving.ts:17`, `workers/api/client/connect/leaving.ts:41` |
| 05g | Never ask for permission from a closed route | fixed on main (#158, #201) | Nothing is chosen on load (`workers/api/client/make/state.ts:46`); the server refuses an account that is not invited before it goes to the provider (`workers/api/src/connect/handlers.ts:225`) |
| 05h | Offer a file or a sample instead | fixed on main (#201) | Three separate ways in (`make/index.html:55`) and "Import a file instead" in the connect panel (`workers/api/client/connect/panel.ts:188`) |

## Page 3: usability

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 06a | Home at 320 × 740: the hero covers the second navigation row | still true | Local render: navigation 180 to 246 px from the top, hero card from 216 px. The first screen is one fixed-height layer that hides what does not fit (`assets/css/ga-landing.css:4`, `assets/css/ga-landing.css:6`) and the navigation wraps (`assets/css/ga-landing.css:18`) |
| 06b | Points inside "For makers" and "Sign in" hit the covering element | still true | Local render: the centre of both links returns the hero card; Moments, Make a piece and Explore are reachable |
| 06c | Use the same compact header as Make | still true | Home switches the shared header off (`index.html:3`) and draws its own (`index.html:35`). The shared one has a menu button below 900 px (`assets/css/ga-ui.css:257`) |
| 07a | Make at 390 × 844: only two step names fit | still true | Local render: steps 1 and 2 end at 187 and 360 px, step 3 at 566 px. The bar scrolls sideways with its scroll bar hidden (`assets/css/ga-make.css:4`) |
| 07b | The invite-only card appears first | still true | `make/index.html:56` stands before the import and example cards |
| 07c | The example explanation reaches below the first screen | still true | Local render: the example card runs from 726 to 906 px in an 844 px window |
| 07d | Show "Step 1 of 5" with a full progress menu | still true | "n of 5" is written only in the browser tab's title (`workers/api/client/make.ts:711`) |
| 07e | Lead with the sample and import, and move closed connections below | still true | Same order as 07b |
| 08a | The marathon link passes a style hint that the start screen does not confirm | still true | The link is `/make/?style=marathon` (`moments/index.html:34`); Make turns it into the Flow style (`workers/api/client/make.ts:107`) and step 1 says nothing (local render) |
| 08b | Six styles show prose and free previews with no artist byline | still true | `workers/api/client/make.ts:69`, drawn at `workers/api/client/make.ts:446`. The static text calls them "our models" (`make/index.html:111`) |
| 08c | Carry a visible model summary across the steps | still true | Step 3 names the style only (`make/index.html:138`); no artist or version anywhere |
| 08d | Compare one source with an artist legend, one changed input and a fixed variation | still true | The same source is shown in all six styles (`workers/api/client/make.ts:460`); there is no legend or changed input. A fixed variation is not possible in this engine version: it is computed from the whole recipe (`workers/api/client/engine/v1/index.ts:50`) |
| 09a | One sample capture produces seven forms | still true | `workers/api/client/make.ts:78`; seven in the local render |
| 09b | Scarf, pendant and print are already selected | still true | `workers/api/client/make.ts:123` |
| 09c | The disabled button says "Choose and pay · 3 forms" | still true | `make/index.html:180`; disabled for an example at `workers/api/client/make.ts:601`. Reproduced in the local render |
| 09d | End the example with "Preview sample print" and "Make mine" | still true | The example's own actions are two refused buttons and "Use your own data" (`make/index.html:153`) |
| 09e | Keep previews out of purchase counts | still true | The count is every chosen form (`workers/api/client/make.ts:599`) |
| 09f | Replace scale claims on arbitrary screens with dimensions and zoom | still true | "Each drawn at its real size" (`make/index.html:177`), from a fixed pixels-per-millimetre number (`workers/api/client/make.ts:49`). Home says it too (`index.html:99`) |
| 10a | Royalties and Licensing read "Not yet" | still true | `dashboard/index.html:22`, `dashboard/index.html:23` |
| 10b | Artist tools, token-based runs and the customer style picker are separate | still true | Workspace reads runs and token prices (`workers/api/client/makers.ts:69`); Make's styles are a fixed list in the page's code (08b). Nothing connects them |
| 10c | An artist release that joins version, inputs, proof, rights, products and agreement | still true | A published version holds a provider id, a parameter form, a price and training notes (`workers/api/src/render/handlers.ts:254`); none of the others |
| 10d | Link each sale to that release and its statement | still true | An order's item names a piece, a proof and a variant, not an artist or release (1.1). No statement exists |
| 10e | Keep the good parts: live work, text descriptions, file guidance, pause and scrub, shortlist, material checks | still true | All are there: `make/index.html:130`, `make/index.html:132`, `make/index.html:150`, `workers/api/client/make.ts:141`, `workers/api/client/make/import-panel.ts:125`, `workers/api/client/objects.ts:47` |
| 10f | Move technical metadata into optional detail | still true | A preview number stands in the main panel of step 3 and in the first sentence of step 4 (`make/index.html:142`, `make/index.html:177`) |

## Page 4: one model, three decisions

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 4.1 | No sample is promoted to a personal order | fixed on main (#182, #183, #201) | Refused in the page (`workers/api/client/make.ts:697`) and by the server (`workers/api/src/consumer/pieces/guard.ts:24`, `workers/api/src/quotes/handlers.ts:201`) |
| 4.2 | The pages agree about what a sample may do | still true | Make: "cannot be kept or ordered" (`make/index.html:38`). Proof and checkout: "can be viewed and kept, but not printed" (`pieces/proof/index.html:201`, `checkout/index.html:44`) |
| 4.3 | Let a visitor change one synthetic split, highlight the change and explain it, also in text | still true | Nothing like it on Make or Moments; an example is a fixed list of points (`workers/api/client/make.ts:67`). In the current engine one changed point also changes the variation and the palette everywhere, because both come from a number computed from the whole recipe (`workers/api/client/engine/v1/index.ts:50`, `workers/api/client/engine/v1/painters.ts:92`) |
| 4.4 | Choose the still to keep, with the other capture still available | fixed on main | `workers/api/client/make/state.ts:76`, `workers/api/client/make.ts:551` |
| 4.5 | Carry the model and palette into a personal session | still true | The style survives (`workers/api/client/make/state.ts:78` does not reset it). The palette is computed from the series, so it changes with new data (`workers/api/client/engine/v1/painters.ts:92`); there is no artist version to carry |
| 4.6 | Ask separately before saving a recipe and before handing an image to a printer | fixed on main (#191, #231) | Two consents before Keep (`workers/api/client/make/keep-step.ts:68`), another before the print partner receives anything (`checkout/index.html:89`) |
| 4.7 | Say that the full image fits inside the trim | fixed on main (#182) | `workers/api/client/proof/model.ts:76` |
| 4.8 | Say that paper and screen colours may differ | still true | No such sentence on `pieces/proof/index.html:171` or anywhere in the proof page |
| 4.9 | One primary action per state | fixed on main (#376, #381) | Tested for pieces, proof, cart, checkout, order, support and Make: `tests/e2e/ui-styles.test.mjs:59`, `tests/e2e/ui-styles.test.mjs:142` |

## Page 5: buyer journey, data and saving

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 5.1 | Try the same synthetic race in several styles | fixed on main | Six examples and six styles (`workers/api/client/make.ts:60`). The styles are the studio's own, not artists' models |
| 5.2 | Offer a sample print view | still true | See 09d |
| 5.3 | Keep the restriction on saving or ordering examples | fixed on main | See 4.1 |
| 5.4 | Make without a file: draw a rhythm, choose a palette, mark three parts | still true | Three ways in exist: connect, import, example (`workers/api/client/make/state.ts:15`) |
| 5.5 | The file panel lists CSV, JSON, GPX, TCX and Health export ZIP | still true | `workers/api/client/make/import-panel.ts:161`. The message for a wrong type leaves ZIP out (`workers/api/client/make/import-panel.ts:68`) |
| 5.6 | It says GPX and TCX use heart rate and time only | still true | The words are there. The field list needs correcting: see 05e |
| 5.7 | Never promise a pace-driven piece for a heart-only import | still true | The marathon moment lists pace (`_data/moments.yml:3`) and leads to Make; no GPX or TCX field gives pace |
| 5.8 | Explain what is missing and suggest a different model | still true | The error text covers files that cannot be read (`workers/api/client/make/import-panel.ts:60`); no style states which input it needs |
| 5.9 | Show time zone, coverage and gaps in words | fixed on main (#110) | `workers/api/client/make/window-segment.ts:378`, `workers/api/client/make/window-picker.ts:242` |
| 5.10 | Show units, pauses and duplicates | still true | Duplicates are counted and never shown (`workers/api/client/make/window-segment.ts:105`); units and pauses are not mentioned in the picker (`workers/api/client/make/window-picker.ts:243`) |
| 5.11 | A missing interval is different from rest | fixed on main (#380) | The line is spaced by time, so a gap stays open and is marked with dashes on the baseline, and the words say so (`workers/api/client/make/window-recipe.ts:153`, `workers/api/client/make/window-picker.ts:260`, `workers/api/client/make/window-picker.ts:262`) |
| 5.12 | Give exact start and end controls | still true | Sliders and one-minute buttons for both ends (`workers/api/client/make/window-picker.ts:149`), usable by keyboard; no field to type a time |
| 5.13 | Let the person choose another event or go on with a subset | fixed on main (#110, #201) | `workers/api/client/make/window-segment.ts:227`, `workers/api/client/make.ts:337` |
| 5.14 | Explain how long the local draft lasts | fixed on main (#378) | `workers/api/client/make/keep-step.ts:175` |
| 5.15 | Explain email verification before Keep | fixed on main (#378) | `workers/api/client/make/keep-step.ts:73` |
| 5.16 | Say what the recipe contains | fixed on main (#378) | What is stored and what is never sent, as two lists: `workers/api/client/make/keep-step.ts:86`, `workers/api/client/make/keep-step.ts:96` |
| 5.17 | Say how to go on on another device | fixed on main (#158, #378) | A screen of its own on Make: `workers/api/client/consumer/other-device.ts:8` |
| 5.18 | Home's "one number" story conflicts with a recipe of up to 600 points | still true | `index.html:102` and `how/index.html:39` against `_data/ga_copy.yml:13` |
| 5.19 | Separate disconnect, stop future use and delete a piece | fixed on main (#263, #381) | `workers/api/client/connections.ts:139`, `pieces/view/index.html:70`, `workers/api/src/index.ts:311` |
| 5.20 | Withdraw a share | still true | No share link for a piece exists, so there is nothing to withdraw; the piece routes are at `workers/api/src/index.ts:315` |
| 5.21 | Erase an account | still true | Built, but the page flag is off, so the page says "NOT OPEN YET" (`_data/ga_release.yml:4`, `workers/api/client/account.ts:331`) |
| 5.22 | Show what happened and what remains for a live order | fixed on main (#182, #381) | `pieces/view/index.html:73`, tested at `workers/api/test/browser/pieces.test.mjs:237`. Disconnect says the same (#380) |
| 5.23 | Do not publish private titles, source dates or measurements | fixed on main (#191) | The certificate stores a print, a size, a paper and an order month (`workers/api/migrations-consumer/0046_certificates.sql:12`); a title is public only if the owner writes one (`orders/view/index.html:137`) |
| 5.24 | "Your file stays here while you preview" only after the processing route is checked | fixed on main | Read by a worker in the page (`workers/api/client/make.ts:216`), drawn in the page (`make/index.html:141`). The sentence in use is `_data/ga_copy.yml:11` |
| 5.25 | Separate permission for remote inference | fixed on main | The buyer path has no remote image or text model. Files are read and art is drawn in the page (5.24); the print file is drawn on the server from the kept recipe, after Keep's consents (`workers/api/src/index.ts:325`) |

## Page 6: commerce

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 6.1 | Show the item, no frame, sheet size and paper before proof | fixed on main (#182) | `workers/api/client/proof.ts:153`; the variant's name says "unframed" (`workers/api/catalog/catalog.staging.json:19`) |
| 6.2 | Show image area, packaging and destination availability there too | still true | Not on the option screen (`pieces/proof/index.html:39`). Countries appear on the shipping page and at checkout (`shipping/index.html:14`); "rolled in a tube" only on the shipping page |
| 6.3 | Offer a room view for scale | still true | None on the proof or object pages |
| 6.4 | Give a price only from a valid catalogue answer | fixed on main (#183) | `workers/api/client/make.ts:647`, `workers/api/src/catalog/handlers.ts:36`; guarded by `workers/api/test/client.noprices.test.mjs` |
| 6.5 | Match the stored master and the proof version | fixed on main (#182) | `workers/api/client/proof.ts:262`, `workers/api/client/proof/model.ts:124` |
| 6.6 | Let the buyer fit, fill, recentre and inspect edges with keys or touch | fixed on main (#182) | `workers/api/client/proof/model.ts:55`, `pieces/proof/index.html:90`. Two limits: the artwork always covers the sheet, so a white border cannot be chosen (`workers/api/client/proof/model.ts:8`), and there is no zoom. The trim, the safe area and the part that is cut off are drawn (#382, `pieces/proof/index.html:73`) |
| 6.7 | A text summary of borders and cropping | fixed on main (#182) | `workers/api/client/proof/model.ts:72` |
| 6.8 | Changes invalidate the approval | fixed on main (#182) | `workers/api/client/proof/model.ts:126`, `workers/api/client/proof/model.ts:152` |
| 6.9 | A screen mock-up never stands in for the proof | fixed on main (#354) | Approve waits until the stored proof image is on screen (`workers/api/client/proof.ts:264`) |
| 6.10 | Collect only what fulfilment needs | fixed on main (#191) | `checkout/index.html:86`; the page says what the print partner gets (`checkout/index.html:95`) |
| 6.11 | Show merchandise, shipping, tax, total, currency, expiry, cancellation and arrival together | fixed on main (#191) | `checkout/index.html:119`, `checkout/index.html:124`, `checkout/index.html:128` |
| 6.12 | Show discount and duties there too | still true | Duties are one link away (`checkout/index.html:132`) and the shipping page says who pays is undecided (`_data/commerce.json:68`). No discount exists in the quote (`workers/api/src/quotes/handlers.ts:57`) |
| 6.13 | Tax treatment | still true | Since #386 the page says "Any tax we are registered to collect is inside the price" (`pieces/proof/index.html:40`). How tax is treated, and the final words, are still to be decided |
| 6.14 | An expired quote keeps what was typed | fixed on main (#191) | Tested: `workers/api/test/browser/checkout.test.mjs:164` |
| 6.15 | Show the difference after a new quote | still true | The old amounts stay until the new price is asked for (`checkout/index.html:112`); then the page says only "New price made" (`checkout/index.html:113`) |
| 6.16 | Settle pending, declined, confirmed and unknown from the order's state | fixed on main (#191, #320) | `workers/api/client/checkout/model.ts:304` |
| 6.17 | No fresh payment while the result is uncertain | fixed on main (#191, #320) | `workers/api/client/checkout/model.ts:307`, `workers/api/client/checkout/model.ts:308` |
| 6.18 | A receipt that can be reached without a wallet | fixed on main (#191, #368) | `workers/api/src/index.ts:369` takes the owner, an emailed link or a lookup code. It has a view of its own (#383) |
| 6.19 | Separate hold, production, dispatch and delivery | fixed on main (#191, #311) | `workers/api/src/orders/timeline.ts:61`; an estimate is labelled as one (`workers/api/client/checkout/model.ts:530`) |
| 6.20 | Show delayed transit | still true | No delayed state in the list of order states (`workers/api/src/orders/state.ts:7`) |
| 6.21 | Allow address fixes only while they are permitted | fixed on main (#191) | `workers/api/client/order-status.ts:308` |
| 6.22 | Show a support case and a next update when a job is held or tracking stalls | still true | A held order gets "We are looking into this order" and, if set, the decision date (`workers/api/client/checkout/model.ts:517`); no case number. There is no message for tracking that stops |
| 6.23 | Report damage from the order or from a separate help page | fixed on main (#191, #264) | `orders/view/index.html:145`, `support/index.html:52` |
| 6.24 | Track the replacement and the refund separately | fixed on main (#383) | Refunds have their own list. A new print is named "Reprint · no charge" (`workers/api/client/checkout/model.ts:433`) |
| 6.25 | A replacement uses the approved master and the original entitlement | fixed on main (#222) | A second job on the same order, from the order's own snapshot (`workers/api/src/orders/attention.ts:179`) |
| 6.26 | Say which certificate stays valid, and how a lost print is handled | still true | One certificate per order and none added for a reprint (`workers/api/src/certificates/issue.ts:84`); no page says this |
| 6.27 | Inspect a real specimen | could not check here | The register says that no product is approved yet (`docs/release/s04-commerce-register.md:107`) |
| 6.28 | Record the supplier and version, and qualify again after a change | fixed on main (#348) | A change of paper, size, supplier or product code withdraws the approval (`workers/api/migrations-consumer/0049_variant_sample_approval.sql:11`, `workers/api/migrations-consumer/0049_variant_sample_approval.sql:16`) |

## Page 7: artist release workflow

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 7.1 | Start with a code sketch, permitted weights or a reviewed hybrid | still true | Code and trained weights can be published, recipe and pipeline are "not yet" (`models/new/index.html:13`, `models/new/index.html:16`); no hybrid and no review |
| 7.2 | Define inputs, ranges, invariants, variation, fallback, AI method, cost and runtime | still true | A version has a price, a free-form parameter form and training notes (`workers/api/src/render/handlers.ts:254`); no mapping from a signal to a mark |
| 7.3 | Keep private customer data outside the artist workspace | fixed on main | Consumer data is in its own database, with its own sign-in (`workers/api/src/index.ts:260`) |
| 7.4 | Synthetic fixtures for gaps, duplicates, extremes and dense samples | still true | They exist as engineering tests (`workers/api/test/window.segment.test.mjs:93`); there is no test bench for an artist |
| 7.5 | Review visual drift, provenance, cost and print quality | still true | The page says accepted edits are not recorded (`ai/index.html:23`); no review surface |
| 7.6 | A second operator reproduces the proof from the release package | still true | A frozen project bundle can be drawn again (`workers/api/src/index.ts:454`); it is not tied to a proof |
| 7.7 | Require rights evidence, cleared assets and permitted markets | still true | A dataset carries one declaration word (`workers/api/src/datasets/handlers.ts:97`); no evidence, markets or products |
| 7.8 | Require product approval, signed splits and a public preview | still true | Not in the code. The sample approval of 6.28 is the studio's, not an artist's |
| 7.9 | Show review notes and version differences | still true | The model page lists versions with price and method (`workers/api/client/models.ts:286`); no notes, no comparison |
| 7.10 | Pause future use without changing existing orders | still true | A model can be set to disabled (`workers/api/src/render/handlers.ts:179`), but an order has no link to it |
| 7.11 | Publishing stays blocked until all checks pass | still true | The release checks for tests, print and rights are not built. A version holds what row 10c lists |

## Page 8: artist payment

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 8.1 | The model owner is credited 70% of the run's tokens, rounded down, on others' successful runs | still true | `workers/api/src/render/handlers.ts:394`, `workers/api/src/render/handlers.ts:397`, `workers/api/src/render/handlers.ts:568` |
| 8.2 | The credit can fail after a successful run | still true | A credit and its run are two separate records (`workers/api/src/render/handlers.ts:568`), and the design needs a state for "credit not recorded yet" |
| 8.3 | Reconcile missing run credits | still true | The daily match covers payments, refunds, disputes and print jobs (`workers/api/src/jobs/ledgerMatch.ts:28`). Run credits are not part of it yet |
| 8.4 | Physical sales need their own agreement, currency and settlement history | still true | None exists. "Royalties" on the dashboard means on-chain resale (`dashboard/index.html:44`) |
| 8.5 | Show basis, licence, products, reserve, refund rules, currency and timing before sale | still true | No agreement surface |
| 8.6 | Collaborators accept shares that total 100% | still true | "Shared models with earn-out splits … are not built yet" (`workspace/index.html:35`) |
| 8.7 | Pending, held, available and paid are different balances | still true | One token balance and lifetime totals (`workers/api/migrations/0018_token_service.sql:31`) |
| 8.8 | Link each entry to an opaque order, release, contract and proof | still true | A token entry points at a render job (`workers/api/migrations/0018_token_service.sql:51`) |
| 8.9 | A statement to download, a correction reason and a dispute route | still true | None for artists |
| 8.10 | A replacement is a new job on the original sale | fixed on main (#222) | See 6.25 |
| 8.11 | A refund adds an adjustment | still true | Buyer refunds are their own records; no artist line exists to adjust |
| 8.12 | A failed transfer remains owed | still true | No artist transfer exists |
| 8.13 | Match orders to accruals and payouts | still true | See 8.3 |

## Page 9: expansion ideas

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 9.1 | Why this shape? | still true | Not built: see 4.3 |
| 9.2 | A private edition card and a separate public preview | still true | The public side exists (`orders/view/index.html:132`); no private story and no paper insert |
| 9.3 | Gift the choice | still true | No gift route or table |
| 9.4 | A series over time | still true | Home draws example collections and links them to Make (`index.html:172`); no collection is stored |
| 9.5 | Club editions | still true | Not built |
| 9.6 | Beyond the print | still true | Cloth and jewellery are previews with checks and no price (`workers/api/client/objects.ts:4`) |
| 9.7 | Commission one artist and review a specimen | could not check here | An act of the studio |

## Page 10: gates

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 10.1 | Gate 01: reconcile the deployed pages, API and flags | could not check here | Needs the live service |
| 10.2 | Gate 01: remove contradictory claims | still true | Rows 01a to 05c |
| 10.3 | Gate 02: one example and one eligible import through capture, email and Keep | fixed on main | Automated with synthetic data and a stubbed or local API: `tests/e2e/make-keep-journeys.test.mjs`, `tests/e2e/slice-a/journey.test.mjs`. Not run against a deployed API here |
| 10.4 | Gate 02: prove that a sample cannot reach purchase | fixed on main | `workers/api/test/sample-guard.callsites.test.mjs`, and 4.1 |
| 10.5 | Gate 03: exercise it in staging | could not check here | Needs a staging service with sandboxes. The setup is described in `docs/release/environments.md:7` |
| 10.6 | Gate 04: rehearse release review, attribution, partial refund, split dispute and failed payout | still true | Only the buyer's partial refund exists |
| 10.7 | Gate 05: verified seller, destinations, policy review and permissions | still true | The commerce values are marked pending (`_data/commerce.json:3`). The decision packet lists what is still to be signed (`docs/release/decision-packet.md:3`) |
| 10.8 | Keep remote AI and wearables gated independently | fixed on main | Connection has its own access setting per provider (`workers/api/src/connect/handlers.ts:225`); the buyer path has no remote AI (5.25) |

## Page 11: validation

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 11.1 | Moderated test with a first-time buyer | could not check here | Needs people |
| 11.2 | Widths 320, 390 and 1440, keyboard, touch and reduced motion | fixed on main | Automated: `tests/e2e/header-split.test.mjs:47`, `tests/e2e/keyboard-smoke.test.mjs`, `tests/e2e/a11y-make.test.mjs`. They did not catch 06a and 06b: the narrow-width test checks for sideways scroll, not for covered links (`tests/e2e/mobile-perf.test.mjs:14`) |
| 11.3 | 200% zoom | fixed on main | Tested on Make, steps 1 to 3 only: `tests/e2e/a11y-make.test.mjs:281`. No other page has such a test |
| 11.3b | Width 768 | still true | No browser test uses it |
| 11.4 | Screen readers, low memory and lost connection on real devices | could not check here | Needs devices |
| 11.5 | Inspect what reaches providers, printer, support, analytics and links | fixed on main | Automated leak scans on synthetic signals: `workers/api/test/leak.commerce.test.mjs`, `workers/api/test/admin.leak.test.mjs`. What the live providers receive could not be checked |
| 11.6 | A deleted private asset does not come back after a restore | fixed on main | Deletions are replayed after a restore, tested in `workers/api/test/account.replay.test.mjs`. A live restore was not checked |
| 11.7 | Funnel measures from model view to delivery | still true | 14 closed events from the way in to delivery (`workers/api/src/analytics/events.ts:21`); no model view, valid import or capture event, and `render_completed` does not separate examples (`workers/api/src/analytics/events.ts:28`) |
| 11.8 | Artist measures: review time, unmatched earnings, payout failures | still true | No artist release or payout to measure |
| 11.9 | Follow-up after delivery, with separate permission | still true | Not in the list of notices (`workers/api/src/notify/kinds.ts:3`) |

## Page 12: scope

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 12.1 | The repository has account, pieces, proof and checkout logic and registers model and gallery routes | still true | `workers/api/src/index.ts:315`, `workers/api/src/index.ts:511` |
| 12.2 | The older planning registers still call some visible screens planned or unavailable | still true | Issue #102, read today: `/account/` and `/pieces/` are "PLANNED", `/orders/` is "UNAVAILABLE". All three have pages on main (`account/index.html:11`, `pieces/index.html:10`, `orders/index.html:11`) |
