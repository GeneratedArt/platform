# Decision log: Artist Systems and Editions

As of 27 December 2026. Three lists: what the owner decided, what the designers assumed, and what is
open. An assumption is not a decision, even when it looks finished on a screen.

This log does not replace `docs/release/decision-packet.md`. Items that are in both are marked with
its number. A signed decision goes into the release record, not here.

## 1. Decided by the owner

Rows 1 to 13 on 25 December 2026, row 14 on 26 December.

| # | Decision | What it means on the screens |
|---|---|---|
| 1 | GeneratedArt is a **trusted studio**, not a marketplace | The studio invites, commissions and reviews artists. No open sign-up. No "catalogue", "store", "listing" or "sellers" on a page |
| 2 | **Artist System** is the name for an artist's versioned way of drawing a moment | It replaces "Moment model" and "model" in page copy. "System" is enough after the first use |
| 3 | **Edition** is the result that a buyer approves and orders | A print is the object an edition arrives as |
| 4 | **Piece** stays for the kept artwork before a proof is approved | Same word as on the site today |
| 5 | Never "limited edition", "one of one" or a number of copies | Screens say "Edition terms: to be agreed" |
| 6 | "AI" is secondary | Only in the method line: "Drawn by code, no AI image" |
| 7 | Navigation. Buyers: Make, Artist Systems, Editions, For artists, Account. Artists: Overview, My systems, Studio, Releases, Earnings, Settings | Used on all boards. Boards without a page of their own link to the nearest one |
| 8 | The colours of the brief: warm paper, ink, one red accent | See the tokens in `HANDOFF.md` |
| 9 | The look of the first 17 boards is approved | All later screens follow it |
| 10 | One **unframed print** first (matches D6) | No other object can be ordered |
| 11 | Held back: public artist pages, a market for plugins or models, other products, delivery to several countries | Shown as proposed or as sketches, never as live |
| 12 | All screens of the first round are approved | What changed on them after that is listed under "Changes on approved boards" below, for the owner to confirm |
| 13 | Six changes that make the paths easier | The buyer sees the own drawing sooner. Total and payment stay in reach on a phone. Long phone pages are shorter. The import asks for one thing at a time. The file is read two presses after Home. A release has the same six steps on every page |
| 14 | A buyer may go on with a missing kilometre | The window without a gap stays the main button. A second button keeps the gap, and the line is drawn dashed there, by the artist's rule. No time is made up |

The six house styles (Flow, Pigment, Diffuse, Light, Geometry, Type) keep their names. So do existing
API routes such as `/v1/models`.

## 2. Assumptions to confirm

The designers had to choose something. Please confirm or replace each one.

### Rules

| # | Assumption | Where | Who confirms |
|---|---|---|---|
| 1 | Two operators have to agree on a refund. One person can only ask | Reconcile | Owner, finance |
| 2 | Withdrawn rights put open orders on hold until a person decides | Provenance, OpsQueue | Owner, rights reviewer |
| 3 | A second person looks at a support answer that the buyer disputes | Support | Studio operations |
| 4 | A buyer can withdraw a deletion request for a short time: the recipe stays until the end of the day. **This differs from the owner's answer (D13) and from main, where the recipe goes at once.** Choose one; a withdrawal needs a new state on the server | Piece, Privacy | Owner, privacy and data |
| 5 | Closing an account waits for an open order, so that the buyer can follow it. Main closes the account at once and finishes the order without it | Privacy | Privacy and data. Related to D13 |
| 6 | After a piece is deleted, its recipe goes at once. The approved print file, the address and the email stay until 60 days after the order is finished | Piece, Privacy | Answered by the owner on 23 December, not signed yet (D12 and D13) |
| 7 | We store captures, a recipe and proofs. We do not store the imported file | Save, Piece, Privacy | Privacy and data. Related to D4 |
| 8 | Buyers' data is never used for training | Provenance, Privacy | Owner |
| 9 | A trained version cannot be printed yet | NewSystem | Owner |
| 10 | Code written with the help of an AI tool stays allowed, after a separate review | Provenance | Owner, studio reviewer |
| 11 | A gap that comes first in the window cannot be kept, because there is no last height to hold | Window | Artist, drawing engine |
| 11b | One missing kilometre is drawn. Whether two or more may be kept is not decided | Window | Artist |
| 12 | An artist cannot see how many buyers there are in a country when there are few orders | Earnings | Privacy and data |
| 13 | The studio operator has to compare a new specimen with the first one after a change of site or paper | PrintApproval, Edition | Print review |
| 14 | After five wrong codes, order lookup pauses for 15 minutes. Main stops the code after five tries; the pause is new | Orders | Studio operations, privacy and data |
| 15 | A certificate comes with the print. A new certificate supersedes the old one | Edition, Verify | Owner. Main knows "valid" and "revoked" only |
| 16 | Operations have four roles: order care, print review, finance, rights review | OpsQueue | Owner. Main has two roles |
| 17 | The artist publishes a version, after the studio's review. The studio cannot publish for the artist | ReleaseNext, RouteMap | Owner. On main it is the other way round: only a studio admin makes a model public |
| 18 | "Fill" can be approved after a warning, as long as the placement is inside the limit that the artist set | Proof, PrintApproval | Artist, print review |
| 19 | Everybody can write to the studio about rights, without an account. The release is on hold until a person has looked at it | ArtistHome, Release | Owner, rights reviewer |

### Made-up examples that look like facts

| # | Example | Where |
|---|---|---|
| 1 | File limits of 60 MB on a computer and 20 MB on a phone | Import |
| 2 | A file with 21 kilometres, of which 12 are used. The first choice has a gap at kilometre 9 | Import, Window |
| 3 | Quote Q1 at €114.00, with cheaper shipping than Q2 | Checkout |
| 4 | Delivery estimate, address, time to cancel, quote and code lifetimes | Checkout, Orders, Order |
| 5 | We pay the duties. This is only an example of how to show them | Checkout |
| 6 | Switzerland as the served country | Checkout, Edition, Order |
| 7 | Contract B with a 60 / 40 split for v1.3 | Terms |
| 8 | Eight test data sets, all limits in millimetres (also the artist's 13 mm and 3 mm for a placement), specimen S-1, papers 1 and 2, print sites A and B | TestBench, PrintApproval |
| 9 | Artist systems, projects and maker projects other than After the Bend. Token counts | ArtistHome, Overview, Moments |
| 10 | Base material, training pictures and licences in the hybrid example. Its texture is a stand-in | NewSystem, Provenance |
| 11 | All other cases and orders in the queue, and every deadline | OpsQueue |
| 12 | The match of a house style to each moment. Its small pictures are placeholders | Moments |
| 13 | The three controls for making without a device | MakeStart |

### Differences between boards to settle

| # | Difference | Suggested answer |
|---|---|---|
| 1 | The mapping editor says 72 lines. The example pictures are drawn with 96 | Take the number from the released system |
| 2 | Screens show different moments of one story, so amounts have different states. The public pages say that ordering is closed; the pages from the proof on show an order | The black line at the top says "later: ordering is open" from the proof on. The line above the title names the day. Keep both when a screen is copied. Overview is set after O42, when new orders are off again |
| 3 | Two counts of days run side by side: release days (tests, print approval, review) and order days (paid, printed, delivered, reconciled). So "day 12" on Print approval comes before "day 1" of order O42 | Write "release day" and "order day" in test data |
| 4 | Print approval and Release show specimen S-1 as approved for v1.2. The public page about the print still gives no paper | The public page names the paper when the print partner is agreed |

**The arithmetic for "Fill"** (row 11 in the next table). The picture is 4 : 5 (on main it is 3 : 4, see fact 5 in `HANDOFF.md`). With "Fit" it is 290 × 362.5 mm. With "Fill" it is
112% of that, 324.8 × 406 mm, on a sheet of 300 × 400 mm. So it passes the cut edge by 12.4 mm on each
side. The safe area starts 5 mm inside the cut edge, so about 17 mm is outside it on each side. The real
print file and the supplier's trim still have to be measured.

### Changes on approved boards

These points changed after the owner approved the boards. Rows 1 to 6 came with the second round of
screens. Rows 7 to 20 came with decisions 13 and 14. Rows 21 to 31 came from the last independent check, on
27 December, and rows 32 to 43 from a team of eight who read and pressed through all boards on the same day. Please confirm each one.

| # | Boards | What changed | Why |
|---|---|---|---|
| 1 | Capture, desktop and phone | The main button says "Continue to save". It said "Continue to the proof". The sentence under it says: "Next you save P17 privately. Seeing it on a sheet comes after that." | A piece is saved first. A proof needs a saved piece |
| 2 | Home at 320 px | In the open menu, the note beside "For artists" says "Maker sign-in". It said "Opens Studio" | The link opens the page for artists. The sign-in is there |
| 3 | Earnings, Studio, Release | Four texts became links and are now underlined: "No payout has been made.", "Reference passed", "Collaborator shares", "Texture licence" | People can see that they are links. If the look has to be exactly the same, show the line only under the pointer and on focus |
| 4 | Studio, Release, Earnings | Buttons that did nothing now answer. This shows only after a button is pressed | The walkthrough can be done to the end |
| 5 | Proof, Model | When a pressed button is replaced by another one, the keyboard focus goes to the new one. It used to get lost | A person who uses a keyboard can go on from there |
| 6 | Proof | A link from a piece or from checkout opens the proof as already approved | On those pages the proof has been approved |
| 7 | Window | The buyer's own preview stands beside the chart and redraws with the window. The decision moved up; activity and time zone moved down | The own drawing used to come two steps later |
| 8 | Window, Import, Model | "Keep the gap, drawn dashed" stands under "Use kilometres 10 to 21". The closed "Continue" is gone from that box. The page of the system names the rule | Decision 14. The release story says that the rule was added to the public page |
| 9 | Compare, Capture, Save | They show the buyer's own kilometres, also as a ring. Capture opens paused, and its large picture follows the second. It used to show the example's line | "Your 12 kilometres" has to be the buyer's own |
| 10 | Import, Make start | Import shows one thing at a time and has 95 words at rest. It had 354. File types, export help and the wearable open on request. The button says "Choose a file", and reading ends by itself | Fewer words and fewer presses before the first drawing |
| 11 | Proof | The warning for "Fill" says about 17 mm at the left and at the right. It said 6 and 7. The named distances follow the picture when it is moved | See the arithmetic above |
| 12 | Checkout | The two answers stand together near the top. The summary says what is still needed. On a desktop its picture is smaller, so that the button is on the first screen. On a phone, total and button stay in reach. The sale terms say the same in fewer words | The button was 2,547 px down the page |
| 13 | Privacy, For artists, Terms, on a phone | Parts of the page open on request, with "Open all" at the top. The pages are less than half as long. The desktop pages are as they were | 4,130, 5,735 and 4,465 px of reading |
| 14 | For artists | The artist's public page moved to a page of its own, `Artist` | Two pages stood on one board |
| 15 | Test bench, Provenance, Print approval, Terms, Release, Review and publish | A strip with the same six steps stands under the header | An artist could not see what still blocks a release |
| 16 | Studio, Test bench | A rule that is set in Studio reaches the tests. "Run the tests again" | It used to start from the beginning |
| 17 | Earnings | The filters work. "No order matches these filters" has a way back. The product is called "Print" in the line | They took a value and changed nothing |
| 18 | Reconcile, Provenance | The closed button names what is missing. One heading says "Declared" where it said "Checked in tests" | The reason was general. Nothing had been checked |
| 19 | Every page | "Skip to content" appears on the first press of Tab. The blue ring on a field touches its edge. With text at 200% no page of 390 px scrolls sideways | Keyboard, and people who enlarge the text. At rest and at normal size nothing looks different |
| 20 | Collaborate (sketch) | "He" became the name | Nobody's pronoun is guessed |
| 21 | Capture, Save | The drawing has the shape of the stills, 4 : 5. On a desktop the controls stand beside it. A new still gets its own picture, is chosen at once and goes on to Save | Where the buyer stopped had no effect: Save always showed capture 2 |
| 22 | Save | Three boxes instead of one: 18 or older, use of the kilometres, keeping the recipe | The server asks for two consents, each with a statement of age |
| 23 | Window, Compare, Model, Test bench | The words now speak of the middle of the band. The legend has a new row, "Curve": the artist bends the whole band | The highest edge was not the slowest kilometre, and a runner can see that |
| 24 | Proof, Print approval | "Make a new proof with this placement". Up to the artist's limit it can be approved after a warning | A moved picture was a dead end, and the two pages gave opposite rules |
| 25 | Order, Proof, Print approval | Order shows the sheet of proof 3 with its white border. The border is named on all four sides: 19 mm at the top and bottom, 5 mm at the sides | A buyer compares a damaged print with this page |
| 26 | Checkout, Support, Privacy | The permission to print names the print size and the buyer's name. Photos are seen by order care and print review | The old sentences promised less sharing than there is |
| 27 | Piece, Privacy | The print file, the address and the email go 60 days after the order is finished. "Final receipt" is on day 84, not day 24 | Assumption 6 |
| 28 | Proof and all later pages, Checkout states | The black line says "later: ordering is open". A new state shows checkout while ordering is closed | The public pages say that ordering is closed |
| 29 | For artists, Release, Support | A short form, "Write to the studio" | These links opened the form for a damaged print |
| 30 | Home | On a phone the picture is smaller, so that the red button is on the first screen. "Try an example" opens the two drawings | The first screen had no button, and the button opened a page without the example in view |
| 31 | Test bench, Order, Library | A file with 3 kilometres is refused. "Branch A / Branch B" became "New print / Money back". "Checked in tests" became "Declared" | The tests contradicted the buyer's page. Plain words |
| 32 | Support, Order, Return | "Contact support" from an order keeps the order. "Report another problem" opens an empty form. "Case C-7" opens the first report with its answer. An added photo is counted. A lost order needs a receipt number or an email | The report said "Not about an order", and day 9 opened again on day 10 |
| 33 | Save | It starts with the email and checks it. It says that an unsaved drawing stays 30 days | It named an address that nobody had typed. Main deletes a draft after 30 days |
| 34 | Piece, Privacy | "Data and privacy" opens the request that was just made. Sharing can be allowed again and a new link made. "Approved master" became "Print file of proof 3" | The way back was missing. One name stood for two files |
| 35 | Orders, Window, Save, Verify, Terms | A field that is refused gets a red border, and its message is tied to it. On Window the reason stands under the fields. Terms tells an empty share from one that is not valid | As the state boards show it |
| 36 | Capture, Save | Links back to the step before. They keep the treatment and the stills | The browser's Back lost them |
| 37 | Print approval | "Submit v1.2 for review". It names the sale terms as the second condition for a sale | The first submission was not drawn |
| 38 | Provenance, Terms | When a later page looks back, the six steps show what is done | Finished steps showed "Draft" |
| 39 | Reconcile, Operations queue | "Ask a second operator", "Lift the hold" with a reason, a day for the decision. v1.1 stops new pieces, not orders | The refund had no way on. v1.1 never had a print |
| 40 | Test bench, Proof | The seconds add up to 2.7 and 3.0. One figure for one cut | Two sums and two figures were wrong |
| 41 | Earnings, Overview | Earnings names its moment, before batch 1. Tokens: After the Bend uses none | Two pages seemed to disagree about the payout |
| 42 | Print page | "Fill" cuts all four edges. The paper is named when the print partner is agreed | Same words as the proof |
| 43 | Library, For artists | The same sentences as the pages. The message to the studio is W-12 | M-12 is the print master |

## 3. Open decisions

| # | Decision | Who decides | Blocks |
|---|---|---|---|
| 1 | **Artist terms**: licence, territories, buyer uses, reprints, what is deducted, reversals, vesting, timing | Owner and artists, with counsel | A08 to A11, any commission |
| 2 | **Rate and basis** of the artist's share. The 20% and the 70 / 30 are made up | Owner and artists | A08, A10 |
| 3 | The rule for an odd cent when shares are split | Finance | A10 |
| 4 | **Edition terms**: whether prints are numbered, how many copies, what a replacement does to a certificate | Owner and artists | B11, B16, certificate wording |
| 5 | **Retention** of support photos, order and payment records, partner copies, artist records, exports, messages to the studio. The print file, the address and the email are answered: see assumption 6 | Owner and counsel (D12) | B16, B17, A05 |
| 6 | **Supplier**, print site, paper, trimmed size, and who approves a sample | Owner, print review (D7) | B11, B12, A07 |
| 7 | **Tax and duties**: treatment, wording and who pays | Owner and counsel | B13, A10 |
| 8 | **Seller, countries and currency** | Owner (E1 to E3) | B11, B13 |
| 9 | Sale terms, returns, damage and cancellation policy | Owner and counsel | B13, B15, B16 |
| 10 | Support channels and answer times | Owner, studio operations | B16 |
| 11 | **Operations navigation**. The boards use Queue and Reconcile | Owner | O01, O02 |
| 12 | **Second operator for refunds**: whether it is needed, for which amounts, and what happens when nobody is there | Owner, finance | O02 |
| 13 | **Engine change for "change one split"**: a new engine version with a fixed variation and colour chosen by the artist | Drawing engine lead, with the owner | B03, B07, A04 |
| 14 | **Pinned versions**: where the release id is stored, and how long an old version can still be drawn | API lead, with the owner | B10, B12, A09, A10 |
| 15 | The shape of a picture: 4 : 5 as here, or 3 : 4 as on main. White borders ("Fit"), zoom and typed offsets on the proof follow from it | Owner, artist, print review | B08, B12 |
| 16 | The address for Artist Systems and Editions, and what happens to `/explore/`, `/galleries/` and `/objects/` | Owner, front end lead | B02, B03, B11 |
| 17 | The way in without a device: whether an artist may allow a piece with no data | Owner and artists | B04 |
| 18 | What may still be ordered after a system is retired | Owner and artists | B10, A12 |
| 19 | Who reviews systems and rights, and who stands in | Owner | A05, A09, O01 |
| 20 | Payout service, identity and tax setup, threshold and hold reasons | Owner, finance | A11 |
| 21 | Whether a system can be agreed in the design while its terms are open. The boards offer a marked simulation step so that the story goes on | Owner | A08 |
| 22 | How many artists are needed before artist events are sent | Owner, privacy and data | Analytics |
| 23 | **Recipe with a gap**: how a missing reading is stored, so that a piece can be drawn again as it was | Drawing engine lead, with the artist | B06 (the second button), B07 to B10 |

## 4. Later

None of these is part of the first release. Each has a sketch with a list "Can start when".

| Item | Board | First condition |
|---|---|---|
| Gift invitation (B18) | `Gift-1440` | The print can be ordered, delivered and put right for people who buy for themselves |
| Scarf, garment, pendant (B19) | `Products-1440` | The same, then an own drawing, supplier, specimen and remedy for each object |
| Collaborate and retire (A12) | `Collab-1440` | Artist terms are agreed |

Also later, with no board: a wearable connection for everyone, delivery to more countries, public
artist pages, a series over time, club editions, and any remote AI step on the buyer's path.
