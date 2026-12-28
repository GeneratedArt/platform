# Issue plan: Artist Systems and Editions

Written on 27 December 2026 against `main` at `3aa146f3`. The issues are filed after the owner merges this
folder: one GitHub issue for each entry, one tracking issue, label `artist-systems`, milestone "Artist Systems
and Editions". No existing issue is changed; related ones are named.

How to read an entry:

- **Design** names boards in `pages/`. The row with the same letter and number in `HANDOFF.md` has the state,
  the unresolved data and the test. That row is part of the issue.
- **Waits for decision n** is the number in list 3 of `DECISIONS.md`. Do not start the blocked part before the
  owner has answered. Never fill the gap with a value from a board: amounts, rates, days and names there are made up.
- P1: needed before a buyer can meet an artist's system on the site. P2: the artist's and the studio's side, or later.
- Where `docs/design/release-journey/SPEC.md` describes behaviour (routes, tables, guards), it is right.
- Every issue needs: keyboard from start to end, no sideways scroll at 390 and 320 and at 200% text, no script
  error, made-up data only in tests, and everything behind the switches that exist today.

## Order of work

| Step | Issues | Result |
|---|---|---|
| 1 Shared parts | AS-01 to AS-09 | One truth for ordering, versions, input and drawing |
| 2 The buyer's way to a piece | AS-10 to AS-17 | From Home to a kept piece of a named artist |
| 3 The buyer's way to a print | AS-18 to AS-20 | Proof, checkout and orders name artist and version |
| 4 The artist's side | AS-21 to AS-25 | From an invitation to a released version |
| 5 Money and operations | AS-26 to AS-28 | Terms, statement, payout, queue. Only after decisions 1 and 2 |

| ID | P | Title | Depends on | Owners | Waits for decision |
|---|---|---|---|---|---|
| AS-01 | P1 | One source for "can I order", used by every page | – | WEB, API | – |
| AS-02 | P1 | Names, menus and shared colours | – | WEB, OWNER | 16 for new addresses |
| AS-03 | P1 | A release record, and its id on piece, proof, order and certificate | – | API | 14 |
| AS-04 | P1 | Read kilometre splits from a file | – | WEB | – |
| AS-05 | P1 | Engine version in which one changed split moves one part | AS-03 | WEB, API | 13 |
| AS-06 | P1 | Store where a reading is missing | AS-04, AS-05 | WEB, API | 23 |
| AS-07 | P1 | The shape of the picture and the rule for its place on the sheet | AS-05 | WEB, API, OWNER | 15 |
| AS-08 | P2 | Certificates: a replaced one says so | AS-03 | API, WEB | 4 |
| AS-09 | P2 | New analytics events, after a privacy review | – | API, OWNER | 22 for artist events |
| AS-10 | P1 | Home: a named artist, one line on ordering, two ways in | AS-01, AS-02 | WEB, OWNER | – |
| AS-11 | P1 | Moments: filters, separate groups, an example that survives an outage | AS-02, AS-03 | WEB | 16 |
| AS-12 | P1 | The page of an Artist System, with the packaged example | AS-02, AS-03 | WEB | 13, 16 |
| AS-13 | P1 | Make: start, import and result, one thing at a time | AS-03, AS-04 | WEB | 17 for the way without a device |
| AS-14 | P1 | Choose the kilometres, with a live preview | AS-04, AS-06 | WEB | 23 for the kept gap |
| AS-15 | P1 | Compare two treatments and capture a still | AS-05, AS-14 | WEB | 15 |
| AS-16 | P1 | Save: three separate boxes, or end the example | AS-15 | WEB, API, COUNSEL | – |
| AS-17 | P1 | Your pieces and one piece: artist, version, what a deletion does | AS-03, AS-16 | WEB, API | 18 |
| AS-18 | P1 | Print page and proof with the artist's limit | AS-07, AS-17 | WEB, API | 4, 6, 8, 15, 16 |
| AS-19 | P1 | Checkout and return: what is missing, what changed, one order | AS-01, AS-18 | WEB, API | 7, 8, 9 |
| AS-20 | P1 | Orders, support and privacy in the new layout | AS-03 | WEB, API | 5, 9, 10 |
| AS-21 | P2 | For artists, and "Write to the studio" | AS-02 | WEB, API | 5, 10, 19 |
| AS-22 | P2 | Overview and a new Artist System | AS-03 | WEB, API | – |
| AS-23 | P2 | Mapping editor and test bench | AS-05, AS-06 | WEB, API | 13, 23 |
| AS-24 | P2 | Provenance record and the artist's print approval | AS-03, AS-07 | API, WEB | 5, 6, 19 |
| AS-25 | P2 | Review and release of a version | AS-03, AS-23, AS-24 | API, WEB | 14, 19 |
| AS-26 | P2 | Terms and shares | AS-25 | OWNER, COUNSEL, API | 1, 2, 21 |
| AS-27 | P2 | Statement of sales, and payouts | AS-26 | API, WEB, OWNER | 1, 2, 3, 7, 20 |
| AS-28 | P2 | Operations: queue and reconciling an order | AS-25; AS-27 for the artist line | API, WEB, OPS | 11, 12, 19 |

Not filed, because they are sketches: gift (B18), further products (B19), collaborate and retire (A12), and public
artist pages (A01, `Artist`), which the owner holds back.

## Step 1: shared parts

### AS-01 · One source for "can I order", used by every page

**Priority** P1 · **Owners** WEB, API · **Depends on** nothing · **Related** #59, #36

The answer stands in several places today. `_data/ga_release.yml` holds `orders`; only the account and pieces pages
read it. Home, the object pages, Make and the policy pages have the sentence written in. On the day ordering opens,
these pages would disagree.

- **Routes**: `/`, `/make/`, `/make/how/`, `/how/`, `/objects/`, `/checkout/`, `/cart/`, `/pieces/`, `/account/`
- **Files**: `_data/ga_release.yml`, a new include with the availability line, `index.html`, `make/index.html`, `make/how/index.html`, `how/index.html`, `objects/` (three pages), `checkout/index.html`, `cart/index.html`, `privacy/index.html`, `privacy/health-data/index.html`, `pieces/proof/index.html`, `workers/api/client/proof.ts`, `workers/api/client/account.ts`, `workers/api/client/pieces.ts`
- **Contract**: none new. The server still refuses an order while checkout is closed; a page never decides that
- **Done when**: one value changes the sentence on every page; no page says anything else about ordering; a price or a delivery date is shown only next to that sentence
- **Tests**: build the site with `orders` on and off and compare the sentence on each route (`tests/e2e/routes.test.mjs`)
- **Design**: B01, B11, B13 (`Checkout-States`: ordering is closed)

### AS-02 · Names, menus and shared colours

**Priority** P1 · **Owners** WEB, OWNER · **Depends on** nothing · **Waits for decision** 16, only for new addresses

Page copy says "model" and "models" (for example `index.html`, `explore/index.html`, `models/`); the owner chose "Artist System" and "Edition". Buyers and artists get
their own menu. The colours and type of this set replace values in the shared files, once.

- **Files**: `_data/ga_nav.yml`, `_includes/ga/nav.html` (one menu for everybody today), every page with one of the words (`make/index.html` says "1 of 1"), `_data/ga_copy.yml`, `_layouts/ga.html`, `assets/css/brand.css`, `assets/css/ga-ui.css`
- **Contract**: API routes such as `/v1/models` and the names of the six house styles stay
- **Done when**: both menus are as in decision row 7; an entry without a page of its own leads to the nearest page; words that decision rows 1 and 5 rule out appear on no page; no page has its own copy of a colour
- **Tests**: `tests/e2e/header-split.test.mjs`, `tests/e2e/ui-styles.test.mjs`, `tests/e2e/a11y-shell.test.mjs`; add a search of the built site for the words
- **Design**: tokens in `HANDOFF.md`; `Library-Components`; all boards

### AS-03 · A release record, and its id on piece, proof, order and certificate

**Priority** P1 · **Owners** API · **Depends on** nothing · **Waits for decision** 14

A piece stores a style and an engine version, no artist release, and a run uses the newest version of a model. So
nothing can say today "this print was made with After the Bend v1.2". Fact 2 in `HANDOFF.md`.

- **Files**: a new consumer migration with its way back, `workers/api/src/consumer/pieces/handlers.ts`, `workers/api/src/consumer/recipe.ts`, `workers/api/src/proofs/handlers.ts`, `workers/api/src/orders/handlers.ts`, `workers/api/src/db/orders.ts` (order snapshot), `workers/api/src/certificates/issue.ts`, `workers/api/src/certificates/handlers.ts`, `workers/api/src/render/handlers.ts`
- **Contract**: a read of one release and a list of the live ones: artist, system, version, state, input it needs, engine version, date, what each mark means, what stays locked, runtime, privacy, rights, and the limit for a placement (empty until the artist sets it). Public fields only
- **Data**: a released version never changes. Old rows have no release and say so; nothing is guessed for them
- **Done when**: piece, proof, order and certificate return the same release id; a second release changes none of them
- **Tests**: a piece, proof and order made on v1.2 still say v1.2 after v1.3 is live; an update of a released row is refused by the database
- **Design**: B03, B10, B12, B15, A09

### AS-04 · Read kilometre splits from a file

**Priority** P1 · **Owners** WEB · **Depends on** nothing · **Related** #51, #75

The reader knows one time column and one column of numbers. It has no kilometre, split time, unit of distance or
missing row, so the first Artist System has nothing to draw from.

- **Files**: `workers/api/client/make/import-panel.ts`, `workers/api/client/import/`, `workers/api/src/signals/schema.ts`
- **Contract**: none. The file stays in the browser
- **Done when**: a file with 21 splits gives 21 kilometres with a time each; a kilometre without a time is named and never zero; a wrong column or unit is refused with the reason; duplicates and pauses are named; laps that are not kilometres are refused
- **Tests**: `workers/api/test/browser/make-import.browser.test.mjs` with generated files: complete, one missing, duplicate row, miles, three kilometres only, wrong column
- **Design**: B05 (`Import` + States), the eight data sets of `TestBench`

### AS-05 · Engine version in which one changed split moves one part

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-03 · **Waits for decision** 13

On main the variation and the colours come from the whole recipe, so one changed reading redraws everything. The
central promise of the design needs a fixed variation and colours chosen by the artist. Fact 1 in `HANDOFF.md`.

- **Files**: a new folder beside `workers/api/client/engine/v1/` (version 1 is frozen) with the system's two treatments; `workers/api/client/make/window-recipe.ts` (it scales every reading to the window's own lowest and highest); every list of engine versions: `workers/api/src/consumer/recipe.ts`, `workers/api/client/make/keep-model.ts`, `workers/api/src/masters/service.ts`, `workers/api/client/render-print.ts`, `workers/api/client/engine-ref.ts`; a new consumer migration with its way back, because a piece may only have one of the six house styles
- **Contract**: `POST /v1/pieces` accepts the new engine version. Version 1 stays and draws old pieces as before
- **Done when**: a changed split changes the picture only between its neighbours, also when it is the fastest or the slowest; the same recipe gives the same picture in the browser and in the print file; every old piece still draws the same
- **Tests**: `workers/api/test/engine.recipe.test.mjs`; add a comparison of pictures with one changed split, and stored references for version 1
- **Design**: B03, B07, A04

### AS-06 · Store where a reading is missing

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-04, AS-05 · **Waits for decision** 23

A recipe is a list of heights and nothing else. If a buyer keeps a gap, its place is lost when the piece is saved,
and the piece cannot be drawn again as it was. Fact 4 in `HANDOFF.md`.

- **Files**: `workers/api/src/consumer/recipe.ts`, `workers/api/src/consumer/pieces/handlers.ts`, `workers/api/src/consumer/pieces/crypto.ts`, `workers/api/src/consumer/number.ts`, `workers/api/src/masters/browser.ts`, `workers/api/client/make/window-recipe.ts`, `workers/api/client/make/keep-model.ts`, `workers/api/client/render-print.ts`, `workers/api/client/engine/`
- **Contract**: a new recipe version with the places of missing readings. The place may be stored, never a time or a value from the file
- **Done when**: a kept gap is dashed at the last height in both treatments, in the kept piece, in the proof and in the print file; a gap that comes first cannot be kept; the server refuses a recipe whose gaps do not fit its length
- **Tests**: `workers/api/test/engine.recipe.test.mjs`, `workers/api/test/consumer.pieces.test.mjs`
- **Design**: B06, B07, "A kept gap" in `HANDOFF.md`

### AS-07 · The shape of the picture and the rule for its place on the sheet

**Priority** P1 · **Owners** WEB, API, OWNER · **Depends on** AS-05 · **Waits for decision** 15

The boards draw 4 : 5. Main draws, keeps and prints 3 : 4, the shape of the 30 × 40 cm sheet. "Fit", "Fill", white
borders and the artist's limit exist only because of that difference. Fact 5 in `HANDOFF.md`.

- **Files**: the engine folder from AS-05 (version 1 is frozen), `workers/api/client/make/keep-capture.ts`, `workers/api/client/render-print.ts`, `workers/api/client/proof/model.ts`, `workers/api/src/proofs/`, `workers/api/src/masters/` (`browser.ts` refuses any shape but 3 : 4, `service.ts` any scale that leaves a border)
- **Done when**, if a system may set its own shape: one shared function gives the picture's size, its border, the cut and the distance to the safe area for page, proof and print file. If it may not: the boards' placement controls are left out and `HANDOFF.md` says so
- **Tests**: `workers/api/test/proofs.test.mjs`, `workers/api/test/masters.test.mjs` with the figures of the supplier's sheet, not those of the boards
- **Design**: B08, B12, A07, "The arithmetic for Fill" in `DECISIONS.md`

### AS-08 · Certificates: a replaced one says so

**Priority** P2 · **Owners** API, WEB · **Depends on** AS-03 · **Waits for decision** 4 · **Related** #86

Main knows "valid" and "revoked". In the design a replacement print gets a certificate of its own, and the old one
says that it was replaced. A certificate names one print, its artist and version, and no number of prints.

- **Files**: a new consumer migration with its way back (today an order has one certificate, and its states are a closed list), `workers/api/src/certificates/issue.ts`, `workers/api/client/verify/model.ts`, `workers/api/src/certificates/handlers.ts`, `workers/api/client/verify.ts`, `verify/index.html`
- **Contract**: the public answer gets the state "superseded" and the names of artist and version. Never the new number, a name, a date of the run or an order
- **Done when**: valid, superseded, revoked, unknown and unavailable are five different answers in words
- **Tests**: `workers/api/test/browser/verify.test.mjs`; a scan of the answer for anything personal
- **Design**: B16 (`Verify` + States)

### AS-09 · New analytics events, after a privacy review

**Priority** P2 · **Owners** API, OWNER · **Depends on** nothing · **Waits for decision** 22, for artist events · **Related** #41

- **Files**: `workers/api/src/analytics/events.ts` and its test
- **Contract**: only the proposed events and closed word lists of `HANDOFF.md`, "Analytics". No id, amount, free text, provider or time
- **Done when**: each event has a written yes from the privacy review before it is in the registry; artist events are not sent below the number the owner sets
- **Tests**: the registry test refuses an unknown word in every new event
- **Design**: none

## Step 2: the buyer's way to a piece

### AS-10 · Home: a named artist, one line on ordering, two ways in

**Priority** P1 · **Owners** WEB, OWNER · **Depends on** AS-01, AS-02

- **Files**: `index.html`, `workers/api/client/landing.ts`, `assets/css/ga-landing.css`
- **Needs from the owner**: one artist who agreed in writing, and one finished work with a licence. Until then the page names no artist: the names on the boards are fictional
- **Done when**: the first screen at 390 has the picture, the promise and the red button; "Try an example" opens a drawing at once and sends nothing; "For artists" is one step away; nothing is covered at 320
- **Tests**: `tests/e2e/a11y-shell.test.mjs`, `tests/e2e/mobile-perf.test.mjs`
- **Design**: B01

### AS-11 · Moments: filters, separate groups, an example that survives an outage

**Priority** P1 · **Owners** WEB · **Depends on** AS-02, AS-03 · **Waits for decision** 16

- **Routes**: `/moments/`, `/explore/`, `/search/`, `/galleries/`
- **Files**: `moments/`, `workers/api/client/moments.ts`, `workers/api/client/explore.ts`, `workers/api/client/search.ts`, `workers/api/client/galleries.ts`
- **Done when**: systems, house styles and projects by makers are three groups that nobody can mix up; filters are in the address, so that Back keeps them; no result offers a way back; when the service is down, a packaged example still draws
- **Tests**: `tests/e2e/routes.test.mjs`; add: outage, no result, Back
- **Design**: B02

### AS-12 · The page of an Artist System, with the packaged example

**Priority** P1 · **Owners** WEB · **Depends on** AS-02, AS-03 · **Waits for decision** 13 for the live change, 16 for the address

- **Files**: new page and script; nearest today `models/detail/index.html`, `workers/api/client/models.ts`
- **Done when**: artist, version, what it needs, what each mark means, what stays locked, runtime, privacy and rights come from the release record; the page and "Make" name the same version; until AS-05 is done, "change one split" switches between two finished pictures and the page says so
- **Tests**: new: version on the page equals version in the release; example works without the service
- **Design**: B03

### AS-13 · Make: start, import and result, one thing at a time

**Priority** P1 · **Owners** WEB · **Depends on** AS-03, AS-04 · **Waits for decision** 17, for the way without a device · **Related** #51

- **Files**: `make/index.html`, `workers/api/client/make/entry.ts`, `workers/api/client/make/state.ts`, `workers/api/client/make/import-panel.ts`, `workers/api/client/connect/panel.ts`
- **Done when**: the page says which system and version is used, with "Change"; nothing asks for permission on load; choosing a file starts reading; types, limits and export help open on request; after an error the system is still chosen; the connection stays behind its invitation
- **Tests**: `tests/e2e/make-entry.test.mjs`, `workers/api/test/make.state.test.mjs`, `workers/api/test/browser/make-import.browser.test.mjs`
- **Design**: B04, B05

### AS-14 · Choose the kilometres, with a live preview

**Priority** P1 · **Owners** WEB · **Depends on** AS-04, AS-06 · **Waits for decision** 23, for the kept gap

- **Files**: `workers/api/client/make/window-picker.ts`, `workers/api/client/make/window-segment.ts`
- **Done when**: start and end can be typed as well as moved; the drawing beside the chart follows the window; a gap is named in words with two answers, another window or keeping it; "Continue" is closed only with the reason next to it; without AS-06 only the other window is offered
- **Tests**: `workers/api/test/window.segment.test.mjs`, `tests/e2e/make-picker-mount.test.mjs`
- **Design**: B06

### AS-15 · Compare two treatments and capture a still

**Priority** P1 · **Owners** WEB · **Depends on** AS-05, AS-14 · **Waits for decision** 15

- **Files**: `workers/api/client/make/engine-preview.ts`, `workers/api/client/make/captures.ts`, `workers/api/client/make/keep-capture.ts`, `workers/api/client/make.ts`
- **Done when**: both pictures show the buyer's own kilometres; the picture follows the typed second; a new still is chosen and goes on to Save with the same picture; the same second is not added twice; a failed drawing has one sentence and a way on
- **Tests**: `tests/e2e/make-keep-journeys.test.mjs`, `tests/e2e/make-engine-preview.test.mjs`
- **Design**: B07, B08

### AS-16 · Save: three separate boxes, or end the example

**Priority** P1 · **Owners** WEB, API, COUNSEL · **Depends on** AS-15 · **Related** #27, #44, #45

- **Files**: `workers/api/client/make/keep-step.ts`, `workers/api/client/consumer/code-entry.ts`
- **Contract**: unchanged: `POST /v1/auth/email/verify`, `POST /v1/consents`, `POST /v1/pieces`. Any change of consent wording is a new policy version and needs counsel
- **Done when**: 18 or older, use of the kilometres and keeping the recipe are three boxes, none ticked beforehand; "Saved" appears only after the server's receipt; the page says how long an unsaved draft stays in this browser; the example ends without asking for an email
- **Tests**: `workers/api/test/browser/keep-step.test.mjs`, `workers/api/test/sample-guard.callsites.test.mjs`
- **Design**: B09

### AS-17 · Your pieces and one piece: artist, version, what a deletion does

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-03, AS-16 · **Waits for decision** 18 · **Related** #46, #77

- **Files**: `workers/api/client/pieces.ts`, `workers/api/client/pieces/model.ts`, `pieces/index.html`, `pieces/view/index.html`
- **Done when**: drafts on this device and pieces in the account are two lists; a piece names artist, system and version; the question before a deletion says what goes, what stays and until when, in the server's words (`on_delete`); a retired system still shows its pieces
- **Tests**: `workers/api/test/browser/pieces.test.mjs`, `tests/e2e/pieces.test.mjs`
- **Design**: B10

## Step 3: the buyer's way to a print

### AS-18 · Print page and proof with the artist's limit

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-07, AS-17 · **Waits for decision** 4, 6, 8, 15, and 16 for the address · **Related** #53, #83

- **Files**: `objects/index.html`, `workers/api/client/objects.ts`, `pieces/proof/index.html`, `workers/api/client/proof.ts`, `workers/api/client/proof/model.ts`, `workers/api/src/proofs/handlers.ts`, `workers/api/src/catalog/handlers.ts`
- **Contract**: `POST /v1/pieces/:id/proofs` refuses a placement beyond the release's limit; approval stays with one proof and never moves to the next
- **Done when**: size, paper, border and countries come from the catalogue, or say "to be confirmed"; a moved picture needs a new proof, and the old one stays valid until the new one is ready; keys and typed values do the same as dragging; loading and failure have their own words
- **Tests**: `workers/api/test/proofs.test.mjs`, `workers/api/test/browser/proof.test.mjs`, `workers/api/test/catalog.test.mjs`
- **Design**: B11, B12

### AS-19 · Checkout and return: what is missing, what changed, one order

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-01, AS-18 · **Waits for decision** 7, 8, 9 · **Related** #56, #59, #60

- **Files**: `checkout/index.html`, `checkout/return/index.html`, `workers/api/src/quotes/handlers.ts`, `workers/api/client/checkout.ts`, `workers/api/client/checkout/model.ts`, `workers/api/client/order-status.ts`
- **Done when**: the summary names what is still needed; after a new quote the changed lines are marked and have to be reviewed; on a phone total and button stay in reach and never cover the focus; an uncertain payment says "You don't need to pay again"; refresh and Back make no second order
- **Tests**: `workers/api/test/browser/checkout.test.mjs`, `workers/api/test/browser/order-status.test.mjs`, `workers/api/test/quotes.test.mjs`
- **Design**: B13, B14

### AS-20 · Orders, support and privacy in the new layout

**Priority** P1 · **Owners** WEB, API · **Depends on** AS-03 · **Waits for decision** 5, 9, 10 · **Related** #68, #77, #78, #85

- **Files**: `workers/api/client/orders/`, `workers/api/client/order-lookup.ts`, `workers/api/src/orders/timeline.ts`, `orders/view/index.html`, `workers/api/client/order-status.ts`, `support/index.html`, `workers/api/client/support.ts`, `workers/api/client/support/model.ts`, `workers/api/client/account.ts`, `account/privacy/index.html`
- **Done when**: an order names artist and version; a late order has a state of its own; a requested and a confirmed cancellation, refund or replacement are never the same words; support offers the board's kinds of problem, keeps the two that only main has (a return, a missing refund), and says before the photo who sees it; privacy shows each action with its consequence and receipt, and only periods that are decided
- **Tests**: `workers/api/test/e2e/order-lookup.e2e.mjs`, `workers/api/test/browser/support.test.mjs`, `workers/api/test/e2e/account.e2e.mjs`
- **Design**: B15, B16, B17. The two dialogs that the boards miss (after "Cancel the order", and the address form) are on main; keep them

## Step 4: the artist's side

### AS-21 · For artists, and "Write to the studio"

**Priority** P2 · **Owners** WEB, API · **Depends on** AS-02 · **Waits for decision** 5 for how long a message is kept, 10 for answer times, 19 for who answers

- **Files**: new page; `workers/api/src/support/handlers.ts`, `workers/api/src/support/policy.ts`, `workers/api/src/admin/support.ts`, a new consumer migration with its way back (main already takes a question without an order, with an email; its categories are a closed list in the database)
- **Contract**: four new topics on `POST /v1/support/requests`: work, invitation, wallet, rights. The limit for each sender that exists stays; the message has a period after which it is deleted, once decision 5 names it
- **Done when**: the page says that the studio invites and has no application form; a message gets a reference and appears in the support queue that exists (`/admin/support/`), with its topic; role and deadline come with AS-28; what a rights report does to a release follows the owner's answer to assumptions 2 and 19; no answer time is shown before decision 10; statement figures carry the word "example"
- **Tests**: new: each topic arrives in the queue; the answer reveals nothing about other people
- **Design**: A01 (`ArtistHome` + States)

### AS-22 · Overview and a new Artist System

**Priority** P2 · **Owners** WEB, API · **Depends on** AS-03

- **Files**: `dashboard/index.html`, `workspace/index.html`, `workers/api/client/makers.ts`, `models/new/index.html`, `workers/api/client/models.ts`, `workers/api/src/render/handlers.ts`
- **Done when**: one list shows what the artist has to do next, each entry with the page that solves it; it starts with drafts, and AS-23 to AS-27 each add their own entries; render tokens and money from prints are never added up or called by the same name; a new system records input, runtime, privacy and product; a draft is continued, not created again
- **Tests**: `workers/api/test/maker.defects.test.mjs`; new: continue a draft
- **Design**: A02, A03

### AS-23 · Mapping editor and test bench

**Priority** P2 · **Owners** WEB, API · **Depends on** AS-05, AS-06 · **Waits for decision** 13, 23

- **Files**: `studio/index.html`, `workers/api/client/studio.ts`, `workers/api/client/engine/compare.ts`, `workers/api/client/engine/examples.ts`
- **Contract**: a mapping format: feature, transformation, mark, and the rule for a gap. It holds no program code
- **Done when**: a mapping draws the same picture twice; every control has a field; eight named data sets run with the expected result written first; a failed test leads to the control that repairs it; a release cannot be sent with a failed test
- **Tests**: `workers/api/test/browser/engine.styles.test.mjs`; new: a rule set in the mapping reaches the next run
- **Design**: A04, A06

### AS-24 · Provenance record and the artist's print approval

**Priority** P2 · **Owners** API, WEB · **Depends on** AS-03, AS-07 · **Waits for decision** 5, 6, 19 · **Related** #83

- **Files**: a new migration; `datasets/index.html`, `ai/index.html`, `workers/api/client/datasets.ts`, `workers/api/src/datasets/handlers.ts`, `workers/api/scripts/approve_sample.mjs`
- **Contract**: a source with licence, evidence, permitted uses and a state that says who confirmed it. The artist's approval of a printed specimen belongs to one version, paper and site
- **Done when**: missing evidence blocks a release; "declared" is never shown as "checked"; buyers' data can never be added as a source; another paper or site needs a new approval; the approval says what else a sale waits for
- **Tests**: `workers/api/test/sample.approval.test.mjs`; new: missing evidence blocks a release
- **Design**: A05, A07. The operator's form for a specimen has no board

### AS-25 · Review and release of a version

**Priority** P2 · **Owners** API, WEB · **Depends on** AS-03, AS-23, AS-24 · **Waits for decision** 14, 19

On main a maker keeps a model private or shares it by link, and only an admin puts it in the public list
(`public_needs_review`). The boards let the artist publish after the studio's approval: assumption 17. Settle that first.

- **Files**: `models/publish/index.html`, `workers/api/src/render/handlers.ts`, `workers/api/src/internal/audit.ts`, `workers/api/src/admin/`
- **Contract**: draft, in review, changes requested, approved, live, on hold. Each change records who, when and why
- **Done when**: "submit for review" is there and says what is missing; the reviewer sees the differences to the last version; notes come back to the artist; nothing goes live without a review; an unknown outcome closes the button; a hold for rights is lifted only by a person with a reason
- **Tests**: new: P17 stays on v1.2 after v1.3; publishing twice makes one release; a maker cannot publish without a review
- **Design**: A09 (`Release`, `ReleaseNext`), the strip with six steps

## Step 5: money and operations

### AS-26 · Terms and shares

**Priority** P2 · **Owners** OWNER, COUNSEL, API · **Depends on** AS-25 · **Waits for decision** 1, 2, 21

Eleven of thirteen terms are open. Nothing here can be built before the owner, the artists and counsel agree them.

- **Files**: a new migration and page
- **Done when**: the terms are signed outside the site first; shares add up to exactly 100% and every person has accepted; a change is a new agreement for later sales only; no rate from the boards is in the code
- **Tests**: new: 110% and 99% are refused; an old sale keeps its agreement
- **Design**: A08

### AS-27 · Statement of sales, and payouts

**Priority** P2 · **Owners** API, WEB, OWNER · **Depends on** AS-26 · **Waits for decision** 1, 2, 3, 7, 20 · **Related** #61, #79

A ledger for the artist's share of prints. It is not the render token ledger (`/wallet/`) and not the resale of
tokens. Fact 3 in `HANDOFF.md`.

- **Files**: new migration, pages and handlers; reads `workers/api/src/jobs/ledgerMatch.ts`
- **Contract**: lines are added, never edited; amounts in minor units; a payout is "paid" only when the payout service says so
- **Done when**: each line names the sale, version, basis, rate, share and state; a refund is a new line; shares add up to the cent; a replacement print makes no line; a failed payout stays owed; buyers cannot be recognised
- **Tests**: new: the table "The arithmetic to test" in `HANDOFF.md`, with the agreed rate; a failed transfer; a refund after a payout
- **Design**: A10, A11

### AS-28 · Operations: queue and reconciling an order

**Priority** P2 · **Owners** API, WEB, OPS · **Depends on** AS-25; AS-27 for the artist line · **Waits for decision** 11, 12, 19 · **Related** #64, #79

- **Files**: `workers/api/client/admin/queues.ts`, `workers/api/client/admin/actions.ts`, `workers/api/client/admin/money.ts`, `workers/api/src/admin/orders.ts`, `workers/api/src/admin/permissions.ts`, `workers/api/src/admin/reconciliation.ts`
- **Contract**: roles beyond today's two; a refund that needs a second person, if the owner wants that
- **Done when**: messages to the studio, reviews and rights reports are cases with a role, a deadline and a next step; an order shows what each system says and marks what does not match; an action that is off says why and what turns it on; a hold can be lifted, with a reason; everything is in the audit log
- **Tests**: `workers/api/test/e2e/admin.e2e.mjs`, `workers/api/test/e2e/admin.operations.e2e.mjs`, `workers/api/test/ledger.match.test.mjs`
- **Design**: O01, O02
