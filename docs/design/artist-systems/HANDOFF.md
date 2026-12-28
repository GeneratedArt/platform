# Handoff: Artist Systems and Editions

Repository: `GeneratedArt/platform`, branch `main`. Every path below was checked on `main` at
`3aa146f3`, 27 December 2026. The live site was not checked.

This is a design handoff, not a specification. It covers one story from both sides. A buyer turns
a race into one print. The artist whose system drew it can see why the sale paid what it did.

Read these together:

- `README.md`: what is in this folder, what is fictional, what has not been tested.
- `DECISIONS.md`: what the owner decided, what we assumed, what is open.
- `AUDIT-CHECK.md`: what the code does today, row by row.
- `../release-journey/`: the earlier designs and the plan for the first release.

## Relation to the release journey

The release-journey designs (`docs/design/release-journey/`) stay the record of the first release:
one window of data, one kept piece, one print, one order. This set adds two things:

- a named artist and a versioned Artist System on the buyer's path;
- the artist's and the studio's side: make, test, approve, release, earn, reconcile.

Where both draw the same screen, `docs/design/release-journey/SPEC.md` is right about routes,
tables, guards and server behaviour. This set is right about names, layout and copy. If the two
disagree on behaviour, stop and ask. Do not pick one.

## About the design files

The `.dc.html` files in `pages/` are design references. They show the intended look, copy and
behaviour. They are not production code.

- Build the screens in the site's own stack: Jekyll templates, and the TypeScript client in
  `workers/api/client/`. Keep the Worker boundaries as they are.
- `support.js` is the design tool's prototype runtime. Never port it.
- Each page starts its script with a "Prototype helper": it hands a link's `#part` to the next page inside
  the design viewer. Never port it. In the build, a normal address does that.
- Two drawing functions stand in the scripts of `Window`, `Compare` and `Capture`: `ribbonSrc` and
  `ringSrc`. They show the rule, in few lines. The build draws with the engine.
- Nothing in the prototypes calls a server. Buttons marked "Simulation" exist only to move the story on.
- The black line at the top of a board is not part of the page. From the proof on it says "later: ordering is
  open", because the public pages in this set say "Preview only". What a buyer sees at checkout before that day is
  drawn in `Checkout-States`.
- Parts marked "New here" on a `Library-` board are on no screen yet. Review them before you build them.
- A service called "proposed" here is a contract to agree. It is not a deployed API.

File names: `<Name>-1440` is desktop, `<Name>-390` is phone, `<Name>-States` holds the other
states of a screen. `-320`, `-768` and `-LargeText` are extra widths and text at 200%, for some screens.
The desktop home is `Main`.
The boards that start with `Library-` hold the tokens, components, states and access notes. Take keyboard
order and announcements from there. Components 15 to 18 stand with their states on `Library-Components2`.

## Fidelity and tokens

High fidelity for layout, type, spacing, states and copy. Do not copy as values: amounts, ids, day
numbers, limits in millimetres, code lifetimes, file size limits. They come from the server or from
a decision.

| Token | Value | Use |
|---|---|---|
| Paper, band, sheet | `#F8F7F2`, `#EFEDE5`, `#FFFFFF` | Page, tinted section, a sheet or table |
| Ink, secondary text | `#181917`, `#51534F` | Nothing lighter is used for text |
| Hairline, strong rule | `#D9D6CC`, `#181917` | 1 px |
| Accent | `#AA3029`, white text on it | One main action per state, and small captions |
| Focus | `#1755C8` | 3 px ring, 3 px away from a button or link. On a field it touches the edge, so that it stays off the label |
| State words | ok `#1E5E3A`, warning `#7A4B00`, problem `#AA3029` | Always with a word |
| Display | Space Grotesk | 56/60 desktop, 34/38 phone |
| Body | Inter | 16/24 |
| Captions | JetBrains Mono | 13/18 |
| Spacing | 8, with 4 for fine controls | |
| Grid | 12 columns, 1280 wide, 24 gutters. Phone: 4 columns, 16 margins | |

Square corners. No gradients, no shadows on interface parts. Controls are at least 44 px high.
"Skip to content" is the first stop of every page. With text at 200% the header row wraps, and a table that
is too wide scrolls inside its own frame, never the page.
These values differ from the tokens on main (`assets/css/brand.css`, `assets/css/ga-ui.css`). Change the shared tokens in
one place. Do not restyle page by page.

## How to read the table

**Kind**

- **Reuse**: the page does the job; restyle it.
- **Adapt**: the page or component exists and needs new parts.
- **New**: no page exists.
- **Service blocked**: it cannot work, even with a finished design, until a server part or an
  owner decision exists.

**Status** is about the page in the code, not about this design.

- **current**: works without a switch or an invitation. Artist pages need the maker sign-in.
- **preview**: says that it shows examples, or things that cannot be bought.
- **gated**: behind a switch, an invitation, or a sign-in that needs setup.
- **proposed**: no such page.

**Owner role** is the role that has to accept the screen. Nobody has been named.

**Event** names are explained in the next section. "Proposed" events do not exist in the code.

Two needs block most buyer screens and are not repeated in each row: the consumer database, and the
setup of email sign-in.

## Screens

| ID | Boards in `pages/` | Existing route and component | Kind · status | Unresolved data or decision | Analytics event | Owner role | Test |
|---|---|---|---|---|---|---|---|
| B01 Home | `Main`, `Home-390`, `Home-320` | `/` · `index.html`, `workers/api/client/landing.ts`, `assets/css/ga-landing.css` | Adapt · current | One source for "can I order". A named artist with a finished, licensed work. Navigation names in `_data/ga_nav.yml` | Proposed `home_action` | Design lead | `tests/e2e/a11y-shell.test.mjs`. Add: no covered link at 320 |
| B02 Moments | `Moments` + States | `/moments/`, `/explore/`, `/search/`, `/galleries/` · `workers/api/client/moments.ts`, `workers/api/client/explore.ts`, `workers/api/client/search.ts`, `workers/api/client/galleries.ts` | Adapt · current | Filters by occasion, input and object. A packaged example for an outage. A home for the lists that are not systems | Proposed `moment_filtered` | Buyer front end | `tests/e2e/routes.test.mjs`. Add: outage shows the packaged example |
| B03 Artist System page | `Model` | None. Nearest: `/models/detail/` · `models/detail/index.html`, `workers/api/client/models.ts`. Proposed `/moments/model/{slug}/` | New · proposed | A release record: artist, version, inputs, mapping, product, terms. The site is static, so choose a page per system or a query address | Proposed `system_viewed`, `system_example_changed` | Buyer front end | None. Add: the page names the same version as the release |
| B04 Make, start | `MakeStart` + States, `-320` | `/make/` · `make/index.html`, `workers/api/client/make/entry.ts`, `workers/api/client/make/state.ts` | Adapt · current | A system id beside today's `?style=`. The way in without a device is not agreed | Existing `entry_path_chosen` | Buyer front end | `tests/e2e/make-entry.test.mjs`, `workers/api/test/make.state.test.mjs` |
| B05 Import and connect | `Import` + States | `/make/`, `/account/connections/` · `workers/api/client/make/import-panel.ts`, `workers/api/client/connect/panel.ts`, `workers/api/src/connect/handlers.ts` | Adapt · gated (the connection; importing a file works) | **A reader for kilometre splits.** Main reads one time column and one signal column, and knows heart rate, cadence, steps and a plain value (`workers/api/client/make/import-panel.ts:92`, `:254`). It has no kilometre, no split time, no unit of distance and no missing row. File size limits. What each file type gives. The wearable provider's approval | Existing `provider_auth_result`. Proposed `import_result` | Privacy and data | `workers/api/test/connect.panel.test.mjs`, `workers/api/test/browser/make-import.browser.test.mjs`. Add: a file with 21 splits gives 21 kilometres and names the missing one |
| B06 Choose the moment | `Window` + States | `/make/` · `workers/api/client/make/window-picker.ts`, `workers/api/client/make/window-segment.ts` | Adapt · current | Typed start and end. An input specification to test "this system needs 12 splits". Main draws a gap open in its trace. A **kept gap** needs a place in the recipe: see "A kept gap" below | Existing `window_selected` | Buyer front end | `workers/api/test/window.segment.test.mjs`, `tests/e2e/make-picker-mount.test.mjs`. Add: a kept gap opens Continue; a gap that comes first does not |
| B07 Compare | `Compare` + States | `/make/` · `workers/api/client/make/engine-preview.ts`, `workers/api/client/engine/v1/painters.ts` | Adapt · current | **Engine change**: see "Change one split" below | Existing `render_completed`. Proposed `treatment_chosen` | Drawing engine | `workers/api/test/engine.recipe.test.mjs`. Add: one changed split changes one part only; a kept gap is dashed in both treatments |
| B08 Capture | `Capture` | `/make/` · `workers/api/client/make.ts`, `workers/api/client/make/captures.ts`, `workers/api/client/make/keep-capture.ts` | Adapt · current | A picker of still frames. It opens paused, and the large picture follows the second. A new still is chosen at once, as on main (`workers/api/client/make/state.ts:72`), and goes on to Save. The same second is not added twice. The shape of the picture: fact 5 below | Proposed `still_captured` | Buyer front end | `tests/e2e/make-keep-journeys.test.mjs` |
| B09 Save, or end the example | `Save` + States | `/make/` · `workers/api/client/make/keep-step.ts`, `workers/api/client/consumer/code-entry.ts`, `workers/api/src/consumer/pieces/handlers.ts` | Adapt · gated | Saving needs two consents on main, `make_artwork` and `keep_recipe` (`workers/api/src/index.ts:315`), and each needs the statement "18 or older" (`workers/api/src/consent/handlers.ts:79`). The board shows them as three boxes: age, use, recipe. Main shows its own three together at Keep too (`workers/api/client/make/keep-step.ts`); only the wearable connection asks for `make_artwork` earlier (`workers/api/client/connect/panel.ts`). How long a piece is kept. Mail setup. The code entry is on main (#378) | Existing `piece_kept`, `account_upgraded`. Proposed `example_ended` | Privacy and data | `workers/api/test/browser/keep-step.test.mjs`, `workers/api/test/sample-guard.callsites.test.mjs` |
| B10 Your pieces | `Pieces` + States, `Piece` + States | `/pieces/`, `/pieces/view/` · `workers/api/client/pieces.ts`, `workers/api/client/pieces/model.ts` | Adapt · gated | "On this device" next to the account list. Artist and version on a piece. What may be ordered after a system retires | Existing `piece_deleted` | Buyer front end | `workers/api/test/browser/pieces.test.mjs`, `tests/e2e/pieces.test.mjs` |
| B11 Editions: the print | `Edition` + States | `/objects/` · `objects/index.html`, `workers/api/client/objects.ts`, `workers/api/src/catalog/handlers.ts` | Adapt · preview | A production catalogue, the trimmed size, an approved sample, countries, the address for "Editions" | Proposed `print_viewed` | Commerce | `tests/e2e/objects-preview.test.mjs`, `workers/api/test/catalog.test.mjs` |
| B12 Proof | `Proof` + `-320`, `-768`, `-LargeText` | `/pieces/proof/` · `workers/api/client/proof.ts`, `workers/api/client/proof/model.ts`, `workers/api/src/proofs/handlers.ts` | Adapt · gated | White borders ("Fit"): the artwork covers the whole sheet today, because it has the sheet's shape (fact 5 below). The artist's limit for a placement. Zoom and typed offsets. The trimmed size | Existing `proof_approved` | Commerce | `workers/api/test/browser/proof.test.mjs`, `workers/api/test/proofs.test.mjs` |
| B13 Checkout | `Checkout` + States | `/checkout/` · `workers/api/client/checkout.ts`, `workers/api/client/checkout/model.ts`, `workers/api/src/quotes/handlers.ts` | Reuse · gated | Sale terms, seller, countries, duties, tax. What changed after a new quote. The address and the two answers stay for the same quote and proof when the buyer comes back from the proof; the prototype does not store them. The pay bar on a phone is new | Existing `checkout_started` | Commerce | `workers/api/test/browser/checkout.test.mjs`, `workers/api/test/quotes.test.mjs` |
| B14 Return from payment | `Return` + States | `/checkout/return/` · `workers/api/client/order-status.ts`, `workers/api/src/orders/handlers.ts` | Reuse · gated | A payment account | Existing `payment_result` | Commerce | `workers/api/test/browser/order-status.test.mjs` |
| B15 Orders | `Orders` + States, `-320`. `Order` + States, `-768`, `-LargeText` | `/orders/`, `/orders/lookup/`, `/orders/view/` · `workers/api/client/orders/list.ts`, `workers/api/client/order-lookup.ts`, `workers/api/src/orders/timeline.ts`, `workers/api/src/orders/lookup.ts` | Reuse · gated | A "delayed" state. The detail and the lookup were rebuilt on main (#383) | Existing `order_shipped`, `order_delivered` | Studio operations | `workers/api/test/e2e/order-lookup.e2e.mjs` |
| B16 Support and certificate | `Support` + States, `-320`. `Verify` + States | `/support/`, `/verify/` · `workers/api/client/support.ts`, `workers/api/client/verify.ts`, `workers/api/src/support/handlers.ts`, `workers/api/src/certificates/handlers.ts` | Adapt · gated | A support mailbox, answer time and other channels. A "superseded" state | Existing `order_issue`. Proposed `certificate_checked` | Studio operations | `workers/api/test/browser/support.test.mjs`, `workers/api/test/browser/verify.test.mjs` |
| B17 Data and privacy | `Privacy` + States | `/account/privacy/`, `/account/connections/` · `workers/api/client/account.ts`, `workers/api/client/connections.ts`, `workers/api/src/consent/handlers.ts` | Adapt · gated | Retention periods other than the 60 days for the print file, the address and the email. Those are answered by the owner, not signed (`docs/release/decision-packet.md`, D12 and D13), and set in `workers/api/wrangler.toml` as `REPRINT_WINDOW_DAYS`. Share links do not exist: stop, allow again and a new link are all new. Delete and export are built and not switched on | Existing `connection_revoked`, `piece_deleted` | Privacy and data | `workers/api/test/e2e/account.e2e.mjs`, `workers/api/test/account.deletion.test.mjs` |
| B18 Gift (later) | `Gift-1440` | None | Service blocked · proposed | An entitlement paid by one person and used by another. Expiry, refund, privacy | None until agreed | Owner | None |
| B19 Further products (later) | `Products-1440` | `/objects/cloth/`, `/objects/jewellery/` · `objects/cloth/index.html`, `objects/jewellery/index.html` | Service blocked · preview | A supplier, a proof rule, a specimen, rights and a remedy for each object | None until agreed | Owner | `tests/e2e/objects-preview.test.mjs` |
| A01 The artist's page | `Artist` | None. Nearest: `/u/` · `u/index.html`, `_layouts/profile.html`, `workers/api/client/profile.ts`. Proposed `/artist/{slug}/` | New · proposed | Public artist pages are held back by the owner. The facts come from the release record of B03 | Proposed `artist_page_action` | Buyer front end | `tests/e2e/routes.test.mjs` (profile only) |
| A01 For artists | `ArtistHome` + States | None | New · proposed | Invitation status has no service. "Write to the studio" has none either: main takes a question without an order, with an email, but not these four topics (`workers/api/src/support/handlers.ts`) | Proposed `artist_page_action` | Studio, artist relations | None |
| A02 Overview | `Overview` + States | `/dashboard/`, `/workspace/` · `dashboard/index.html`, `workspace/index.html`, `workers/api/client/makers.ts` | Adapt · current | One task list needs releases, reviews and payouts | None | Artist front end | `tests/e2e/header-split.test.mjs` (header only) |
| A03 New Artist System | `NewSystem` + States | `/models/new/` · `models/new/index.html`, `workers/api/client/models.ts`, `workers/api/src/render/handlers.ts` | Adapt · current | A manifest: input, runtime, privacy class, product. Which trained versions may be printed | Proposed `system_draft_created` | Artist front end | `workers/api/test/maker.defects.test.mjs` |
| A04 Mapping editor | `Studio` | `/studio/` is a code editor · `studio/index.html`, `workers/api/client/studio.ts` | New · proposed | A mapping format (feature, transformation, mark) and an engine that reads it | None | Drawing engine | None. Add: a mapping draws the same picture twice |
| A05 Provenance record | `Provenance` + States | `/datasets/`, `/ai/` · `datasets/index.html`, `ai/index.html`, `workers/api/client/datasets.ts`, `workers/api/src/datasets/handlers.ts` | Adapt · current | Evidence, exclusions, consent scope, permitted uses, retention | None | Rights reviewer | None. Add: missing evidence blocks a release |
| A06 Test bench | `TestBench` + States | None. Parts: `workers/api/client/engine/compare.ts`, `workers/api/client/engine/examples.ts` | New · proposed | Eight named data sets, stored references, a pass or fail per release | Proposed `system_tests_finished` | Drawing engine | `workers/api/test/browser/engine.styles.test.mjs` (house styles only). Add: a rule set in the mapping reaches the next run |
| A07 Print approval | `PrintApproval` + States | None for artists. Studio side: `workers/api/scripts/approve_sample.mjs` | Service blocked · proposed | An artist approval record. Crop limits and allowed variation. The operator's entry form is not drawn | None | Print review | `workers/api/test/sample.approval.test.mjs` (studio side) |
| A08 Terms and shares | `Terms` + States | None | Service blocked · proposed | All artist terms: licence, basis, rate, deductions, reversals, timing. Eleven of thirteen are open | None | Owner, with counsel | None. Add: 110% cannot be sent |
| A09 Submit and release | `Release`, `ReleaseNext` | `/models/publish/` opens a form only · `models/publish/index.html`, `workers/api/src/render/handlers.ts` | Service blocked · proposed | Review states, a reviewer role, notes, a comparison. Who publishes: the artist, after the studio's review. On main only an admin makes a model public, and there are no review states (fact 6 below). **A run has to be pinned to a version** | Proposed `system_review_decided` | Studio reviewer | None. Add: P17 stays on v1.2 after v1.3 |
| A10 Earnings and sales | `Earnings` + `-320`, `-768`, `-LargeText` | Tokens only: `/wallet/` · `wallet/index.html`, `workers/api/client/wallet.ts`, `workers/api/src/tokens/handlers.ts` | Service blocked · proposed | An order royalty ledger, separate from tokens. See below | None | Finance | None. Add: the O42 arithmetic, in minor units |
| A11 Payouts | `Payouts` + States | None | Service blocked · proposed | A payout service, identity and tax setup, threshold, currency, timing | Proposed `payout_result` | Finance | None. Add: a failed transfer stays owed |
| A12 Collaborate and retire (later) | `Collab-1440` | None · `workspace/index.html` says that it is not built | Service blocked · proposed | Invitations, disputes, role transfer, retirement rules | None until agreed | Owner, with artists | None |
| O01 Operations queue | `OpsQueue` + States | `/admin/`, `/admin/orders/`, `/admin/support/`, `/admin/audit/` · `workers/api/client/admin/queues.ts`, `workers/api/src/admin/orders.ts`, `workers/api/src/admin/permissions.ts` | Adapt · gated | Records for system review, unmatched royalties and withdrawn rights. More roles. Operations navigation | None. The audit log is the record | Studio operations | `workers/api/test/e2e/admin.e2e.mjs`, `workers/api/test/e2e/admin.operations.e2e.mjs` |
| O02 Reconcile an order | `Reconcile` + States, `-768` | `/admin/orders/view/` · `workers/api/client/admin/actions.ts`, `workers/api/client/admin/money.ts`, `workers/api/src/jobs/ledgerMatch.ts`, `workers/api/src/admin/reconciliation.ts` | Adapt · gated | The artist line has no ledger yet. A second operator for refunds is an assumption | None. The audit log is the record | Finance | `workers/api/test/ledger.match.test.mjs`, `workers/api/test/admin.orders.test.mjs` |

### Parts that are new in this set

| Part | Where it is used | Note for the build |
|---|---|---|
| Live preview | `Window`; the same rule at full size on `Compare` and `Capture` | Drawn in the browser from the file that is already read. Its label and its description name the gap |
| Pay bar | `Checkout-390` | Sticks to the bottom while it takes a third of the window or less. With large text it goes back into the page. Focus that lands behind it is moved clear |
| Section that opens on request | `Privacy-390`, `ArtistHome-390`, `Terms-390`, `Import` | A `details` element with a real heading. A link to a section opens it. On a desktop everything is open. Never put a price, a term to agree to, an error or the main button inside |
| New proof of a changed placement | `Proof`, all sizes | Made only when the placement is inside the artist's limit. Proof 3 stays valid until proof 4 is ready. Approval never moves from one proof to the next |
| Write to the studio | `ArtistHome`; links from `Release`, `Support`, `ArtistHome-States` | Four topics: work, invitation, wallet, rights. A link can choose the topic. It takes the place of the buyer's form, which is about a print |
| Release strip | `TestBench`, `Provenance`, `PrintApproval`, `Terms`, `Release`, `ReleaseNext` | One source for the six states. A step is "Done" only when the server says so |

The board `RouteMap-1440` shows the same list as a picture: both entrances, the release where they
meet, and nine states that move separately. At its end it links to the parts, to the extra widths and
to every States board.

## Analytics

The registry is `workers/api/src/analytics/events.ts`. It holds 14 events. Every property is a
closed list of words. Keep that rule.

**Never in an event:** an email, a name, an address, a raw value, a location, a title, a source date,
a file name, a device or provider name, any id (piece, proof, quote, order, certificate, account),
an amount, free text, or a time taken from the buyer's data.

Used as they are:

| Event | Allowed fields |
|---|---|
| `entry_path_chosen` | `path`: connect, import, sample |
| `provider_auth_result` | `result`: granted, partial, denied, error, expired, not_invited |
| `window_selected` | `source_class`: connect, import, sample. `coverage_band`: full, most, partial, sparse |
| `render_completed` | `style`: the six house styles. A value for an Artist System is a reviewed change |
| `piece_kept`, `proof_approved`, `order_shipped`, `order_delivered`, `connection_revoked`, `piece_deleted` | none |
| `account_upgraded` | `method`: email_code, passkey |
| `checkout_started` | `sku`, `currency`: catalogue values |
| `payment_result` | `result`: paid, pending, declined, expired, abandoned, unfulfillable |
| `order_issue` | `type`: address, supplier_hold, damage, not_received, other, refund_failed, dispute |

Proposed. None of these exists. Each one needs a privacy review and a change to the registry and its test.

| Event | Allowed fields | Question it answers |
|---|---|---|
| `home_action` | `action`: example, own_data, moment, system, artists | Do people find a low-risk first step? |
| `moment_filtered` | `filter`: occasion, style, artist, input, processing, object. `outcome`: some, none | Do filters lead to dead ends? |
| `system_viewed` | `from`: moment, artist, other | Which entrance is used? |
| `system_example_changed` | none | Do people try "change one split"? |
| `import_result` | `result`: unchanged, changed, unsupported, needs_decision, failed | Where does import stop? |
| `treatment_chosen` | `treatment`: ribbon, radial | Is a comparison useful? |
| `still_captured` | `origin`: example, own | Do people reach a still? |
| `example_ended` | `choice`: sample_print, make_mine, try_another | Is the example ending useful? |
| `print_viewed` | `availability`: preview, open | Is a closed print clear? |
| `certificate_checked` | `result`: valid, superseded, invalid, unavailable | Do checks work? Never the number |
| `artist_page_action` | `action`: invitation, statement_example, system | Do artists understand the offer? |
| `system_draft_created` | `method`: code, trained, hybrid | Which way of working is used? |
| `system_tests_finished` | `result`: passed, failed, stopped | Where do releases stop? |
| `system_review_decided` | `result`: approved, changes_requested, held | How does review end? |
| `payout_result` | `result`: started, paid, failed, returned | Do payouts arrive? |

With few artists, an event can point to one person. Do not send `system_draft_created`, `system_tests_finished`, `system_review_decided` or
`payout_result` until there are enough artists to hide in. The owner sets that number.

Clicks are not success. The two outcomes that count are checked after delivery, with separate
permission: the buyer recognises the piece as theirs, and the artist can match the sale to one
correct line.

## Key actions

Contracts written as `POST /v1/…` exist on main. "Proposed" means that engineering has to agree one.

| Action | Role and precondition | Source of truth | Success | Failure and retry | Privacy boundary | Focus goes to |
|---|---|---|---|---|---|---|
| Try an example (B01, B03) | Anyone | Packaged with the page | The example draws in the browser | Works when the service is down | Nothing leaves the browser | Page heading |
| Change one split (B03) | Anyone, example only | The page | Only that part of the line moves. A sentence says so | "Put it back" | None | The button that takes its place; the sentence is read out |
| Read a file (B05) | Anyone, a supported type | The browser | Reading starts when the file is chosen and ends by itself, in words | Cancel, choose again. The system is kept. A wrong column is refused with the reason | The file stays in the browser | "Reading …", then the result |
| Choose a window (B06) | A file was read | The browser | A window with no gap opens Continue. So does a gap that the person keeps | A gap is shown as missing, never as zero. Kept, the line holds its last height there and is dashed. If the gap comes first in the window there is no last height, so only the other window is offered | As above | The message, after either choice. The slider and the fields keep it; the message is read out |
| Capture a still (B08) | A drawing that is paused, playing or finished | The browser | A still with its picture is added and chosen | Earlier stills stay and can be chosen again. The same second is not added twice | As above | Stays on the button |
| Save privately (B09) | Email code entered. Three boxes ticked: 18 or older, use of the 12 kilometre times, keeping the recipe | `POST /v1/auth/email/verify`, `POST /v1/consents` for each of the two consents, `POST /v1/pieces` | "Saved" only after the server's receipt | The draft stays. "Try to save again" | A recipe goes to us, not the file | The receipt, or the retry button |
| Approve a proof (B12) | The stored proof is on screen and matches | `POST /v1/pieces/:id/proofs/:pid/approve` | Continue to delivery opens | A changed placement needs a new proof | The print file stays with us until an order | "Continue to delivery"; the result line is read out |
| Make a new proof (B12) | Signed in. The placement is inside the artist's limit | `POST /v1/pieces/:id/proofs` | "Proof 4 · replaces proof 3". It is not approved yet | Proof 3 stays until proof 4 is ready. Beyond the limit the button is off and says how far | As above | The line that names the new proof |
| Review a new price (B13) | The old quote ran out | `POST /v1/quotes` | Changes are marked. Payment opens after review | What was typed is kept | The address goes to the print partner only after a separate yes | "This price has run out" |
| Pay (B13, B14) | Valid quote, approved proof, print permission | `POST /v1/orders`, then `GET /v1/orders/:id` | "Paid" only from the server | Uncertain: "You don't need to pay again". A refresh makes no second order | The payment service gets no artwork data | The heading that names the state |
| Find an order (B15) | Anyone | `POST /v1/orders/lookup`, `POST /v1/orders/lookup/verify` | A code goes out only if the order matches | The page gives the same answer either way | Masked destination | The code field |
| Report damage (B16) | The buyer, or a person with the receipt | `POST /v1/orders/:id/issues`, `POST /v1/support/requests` | A case number | Works without photos | A warning before a photo is added | Case number heading |
| Delete a piece (B10, B17) | Signed in | `DELETE /v1/pieces/:id` | A receipt: what stops, what stays, until when | "Ask again" | On main and in the owner's answer (D13) the recipe goes at once. The boards keep it until the end of the day, so that a person can withdraw: assumption 4, to be settled. The approved print file, the address and the email stay until 60 days after the order is finished | The receipt |
| Send shares (A08) | Shares total 100%, every person named | Proposed | "Waiting for acceptance", then accepted by all | 110% is refused with the reason | Artists see each other's share, nothing about buyers | The heading that names the state |
| Send for review (A09) | Tests, print, evidence and shares are done. The first submission is drawn on `PrintApproval`; `Release` opens after the first answer | Proposed | "In review". A person decides | The draft is kept | No customer data in Studio | The state heading |
| Publish a version (A09) | The artist, after the studio's approval | Proposed | "Live" only from the server | Outcome unknown: publishing is off | Older pieces and statements are not touched | The state heading |
| Dispute a line (A10) | The artist or a collaborator | Proposed | The line moves to Held | Lines are never edited. A correction is a new line | An opaque order reference only | Stays on the button; what moved is read out |
| Retry a payout (A11) | A failed or returned transfer | Proposed | "Paid" only from the payout service | The amount stays owed | Masked account ending | The state heading |
| Confirm a hold (O02) | The right role, a reason, a ticked box | `POST /v1/admin/orders/:id/actions`; a hold on a refund is proposed | A result with time and role | Outcome unknown: the action is off until it is known | Masked by role | The result message |

## Six facts that change the build

**1. "Change one split" needs a new engine version.** The design shows one kilometre moving while the
colour and the texture stay. On main the variation and the palette are both computed from the whole
recipe (`workers/api/client/engine/v1/index.ts:50`, `workers/api/client/engine/v1/painters.ts:92`).
One changed reading redraws everything in other colours. A fixed variation and artist-chosen colour
need a new engine version. Until then B03 can show the two finished pictures from this design. It
must not claim that the live engine does this.

**2. A version has to be pinned.** The design says that P17 and O42 stay on v1.2 after v1.3. A piece
on main stores a style and an engine version (`workers/api/src/consumer/pieces/handlers.ts:146`). It
stores no artist release. A run uses the newest version
(`workers/api/src/render/handlers.ts:498`). The piece, the proof, the order and the statement all
need the release id.

**3. The 70% token credit is not an order royalty.** The two numbers "70%" in this set have nothing to
do with each other.

| | Token credit, exists | Order royalty, does not exist |
|---|---|---|
| Caused by | Another maker runs a published model | A buyer pays for a print |
| Unit | Prepaid render tokens | Money, in minor units |
| Rate | 70%, rounded down (`workers/api/src/render/handlers.ts:394`) | To be agreed. The 20% on the boards is made up |
| Shares | One owner | To be agreed and accepted. The 70 / 30 on the boards is made up |
| Paid out | Never | Needs a payout service |
| Shown at | `/wallet/`, `/dashboard/` | A10, proposed |

"Royalties" on the dashboard today means a third thing: resale of a minted token. Keep all three
apart in names, pages and tables.

**4. A kept gap needs a place in the recipe.** The design lets a buyer keep a kilometre with no time. The
artist's rule draws it dashed, at the last height. A recipe on main is a list of heights and nothing else
(`workers/api/src/consumer/recipe.ts:41`), so the place of the gap would be lost when the piece is saved,
and the piece could not be drawn again as it was. The recipe has to say where a reading is missing. The
rule belongs to the system's version, not to the page.

**5. The picture has another shape.** Here it is 4 : 5. On main the drawing, the kept still and the print file are
3 : 4, the shape of the 30 × 40 cm sheet (`workers/api/client/engine/v1/painters.ts:13`,
`workers/api/client/make/keep-capture.ts:21`). Everything about "Fit" and "Fill" comes from that difference: the white
border of 19 mm at the top and bottom and 5 mm at the sides, the 12.4 mm past the cut edge, the artist's limit. If an
Artist System may set its own shape, the proof needs a rule for it. If not, the picture covers the sheet and those
controls are not needed.

**6. An artist cannot publish on main.** A maker keeps a model private or shares it by link. Only a studio admin puts
it in the public list (`workers/api/src/render/handlers.ts:63`, `workers/api/src/index.ts:565`). There are no
review states, notes or comparisons. The boards let the artist publish after the studio's approval (assumption 17 in
`DECISIONS.md`). Settle that first; the publish step would be new.

The certificate no longer counts prints: "1 of 1" and "one print exists" went from the page and from the server's answer
with #386. Keep it that way. A piece can be ordered again, and decision 5 rules these words out.

## The arithmetic to test

All made up. EUR, in cents.

| Step | Amount |
|---|---|
| Print 10000, discount −1000 | eligible 9000 |
| Shipping 800, tax 1800, outside the basis | buyer pays 11600 |
| 20% of 9000 | pool 1800 |
| 70 / 30 | 1260 and 540 |
| Later credit −2000, only once confirmed | pool −400, split −280 and −120 |
| Revised | pool 1400, split 980 and 420 |
| Replacement print | no new sale, no new line |

Shares have to add up to the pool to the cent. The rule for an odd cent is to be agreed.

## Exit tests

"Met in design" means that a board shows it. It does not mean that it is built, or that people tested it.

| ID | Result | Why |
|---|---|---|
| B01 | Met in design | Artist, finished print, availability line, both ways in. "For artists" is one step from the menu. 320 board has no overlap |
| B02 | Met in design; returning is open | Six filters, three separate groups, outage with a packaged example. The kept filters are drawn; the prototype does not store them |
| B03 | Met in design; one part open | Three outputs, legend, controls, locked parts, print and rights. The artist's share is not shown, because no terms are agreed |
| B04 | Met in design | Example first, then import, then connection. "Using After the Bend v1.2 · Change". No permission asked on load |
| B05 | Met in design; needs a reader to build | One step at a time: choose, read, result. Cancel and retry. Types, limits, export help and columns open on request. A wrong column or unit is refused with the reason. Limits are made up |
| B06 | Met in design; a kept gap needs a change to build | Gap, pauses, coverage and duplicates in words. Fields and presets next to the slider. A gap is never zero. The buyer's own preview redraws with the window. The gap can be left out or kept |
| B07 | Met in design; needs an engine change to build | Two treatments, same data, undo and reset. The buyer compares two pictures of their own run |
| B08 | Partly met | Play, steps, typed position, still picker and shortlist are drawn, and the picture follows the second. The still that is chosen goes on to Save. A failed render has one sentence and no board of its own |
| B09 | Met in design | Two separate endings. Saved only after the receipt. Age and the two consents are three separate boxes. Wrong and expired code, other device, offline and failure are drawn |
| B10 | Met in design | Device and account lists are apart. Delete says what stays. Ordering after a system retires is "to be agreed" |
| B11 | Met in design; the print is not qualified | One unframed print, true size, room view, country check, no price. No sample has been made or approved |
| B12 | Partly met | Sheet, trim, safe area, fit and fill, keys, typed offsets, artist's limit, new proof after a change. A proof that is loading, and one that did not load, are drawn only as parts in `Library-States`. See also `docs/design/release-journey/` |
| B13 | Partly met | Everything is on one page and a new price needs review. What it says while ordering is closed is drawn. On a phone the total, what is still missing and the button stay in reach. The sale terms are a draft; returns and edition terms are "to be agreed" |
| B14 | Met in design; server behaviour is open | Six separate outcomes and the agreed sentence. "No second order" has to be proved by a server test |
| B15 | Partly met | Recovery works during an account outage. Requested and confirmed are apart. The hold of day 2, with cancel and address change open, is drawn in `Order-States`. The question after "Cancel the order" and the address form are not drawn |
| B16 | Met in design | Five problems, photo warning, case number, escalation. Valid, invalid, unavailable and superseded are separate. Phone and post are "to be agreed" |
| B17 | Met in design; periods are open | Each action has its own consequence and receipt. On a phone three sections open on request. The print file, address and email go 60 days after the order is finished. The other periods are "to be agreed" |
| B18 | Sketch only | Five moments and the conditions to start. No rule is agreed |
| B19 | Sketch only | Own proof rules for scarf, garment and pendant. Nothing can be ordered |
| A01 | Met in design; public pages are held back | Example release, needs, statement example, invitation states, two sign-ins. There is no application form, because the studio invites. A short form reaches the studio about work, an invitation, a wallet or rights |
| A02 | Met in design | One task list, tokens apart from money. Training, datasets and runs have no board |
| A03 | Met in design | Three methods with runtime, privacy, cost and product. Unsupported ways are "planned". The starter works |
| A04 | Partly met; needs an engine | Inputs, live art and mapping, all with fields. A changed split can be compared; in the prototype only kilometre 7 changes. States such as loading and offline have no board |
| A05 | Met in design | All fields. Missing evidence blocks release. Buyers' data is never used for training |
| A06 | Met in design | Eight data sets with the expected result written first. A failed test links to the control. After the rule is set in `Studio`, "Run the tests again" shows the next run |
| A07 | Partly met | Trim, paper, scale, limits and blocked products are drawn. The operator's entry form is not. No real specimen exists |
| A08 | Met in design; no terms exist | Shares must be 100% and accepted. Worked sale and refund. A real agreement cannot be activated while terms are open |
| A09 | Partly met | Draft to live is drawn, with notes, differences and a hold for rights. The same six steps stand on every release page. Scheduled, paused and retired are named, not drawn |
| A10 | Met in design; no ledger exists | Four balances, two linked lines, basis, rate and state. A dispute holds a line. Its loading, empty and error states are drawn only as parts in `Library-States`. The statement file is not designed |
| A11 | Met in design; no service exists | Failed, returned, retried and paid. The amount is owed until the payout service confirms |
| A12 | Sketch only | No rule is agreed |
| O01 | Met in design | Eight case types with role, deadline, action, history and next update. One role is drawn in full |
| O02 | Met in design; one part open | Eleven records compared. The hold can be walked through. Reprint and refund are shown as off, with the reason |

## The walkthrough

A reviewer should be able to point to each of these without help.

| Question | Where | Answer in the story |
|---|---|---|
| Which piece? | `Piece`, `Proof` | P17, capture 2 |
| Which version? | `Model`, `Proof`, `Earnings` | After the Bend v1.2 |
| What data left the device? | `Save`, `Privacy` | A recipe. Not the file |
| Which proof? | `Proof`, `Order` | Proof 3. Proof 2 is superseded |
| What did it cost? | `Checkout`, `Order` | €116.00, illustrative |
| Where is it? | `Order` | Delivered on day 8, damaged. Job 2 is being printed |
| What did the artist earn? | `Earnings` | €12.60 and €5.40. Less if the credit is confirmed |
| What if something fails? | `Return` States, `Payouts` | A payment that stays uncertain; a transfer that fails and stays owed |

### Scenario 3 of the product brief: steps that are shown in another way

Scenario 3 is the order: proof, price, payment, delivery and remedies. Five of its steps are not done
in the words of the brief. When the walkthrough passes, it has covered the second column, not the first.

| The brief asks for | Here | Why |
|---|---|---|
| Approve proof 2 | Shown as history. The story starts at proof 3. Proof 2 is listed as superseded under "Since proof 2" | The story starts after the buyer changed the crop. A Fill proof like proof 2 can be approved after a warning, inside the artist's limit |
| Change the crop, see that checkout is blocked, approve proof 3 | Done with proof 3: approve it, move it, the approval is gone, reset it, approve it again. Or make proof 4 from the new placement and approve that | The rule is the same for every proof. The rest of the story shows proof 3 |
| Let quote Q1 expire, review Q2 | Shown as history. Q1 has already expired when `Checkout` opens. The review of Q2 can be done | The server's clock ends a quote. The prototype has no clock to wait for |
| Paid, hold, production, shipment with a delay, delivered | Checking and paid can be done on `Return`. `Order` is set on day 10 and lists the other days as past. `Order-States` draws days 2, 3, 6 and 8 | The buyer does not have to do anything on these days. The server, the print partner and the carrier move the order on |
| The replacement and the partial refund as two branches | On `Order` they stand next to each other, each with its own state. `Order-States` draws each one alone | In this story the buyer asks for both |

## Suggested order of work

1. One source for "can I order", used by every page. Remove claims that disagree.
2. The buyer's menu on Home, the order of the Make cards, the example ending.
3. The release record, and its id on piece, proof, order and certificate.
4. B03 as a static page with the packaged example.
5. The engine version that makes "change one split" true.
6. Agree the artist terms. Only then build A08 to A11.

Nothing goes on sale because a design was approved. See `README.md` for what has to be tested first.
