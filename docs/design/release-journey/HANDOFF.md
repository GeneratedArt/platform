# Handoff: GeneratedArt Release Journey

Repo: `GeneratedArt/platform` (branch `main`). The implementation brief is in `SPEC.md` —
it is authoritative for backend architecture, routes, tables, guards, migrations, tests and
phasing. `ISSUES.md` in this folder holds the full contract of every issue (`REL-nnn`).
This README covers the designed UI the release must ship with: a first-time visitor connects a
wearable or imports a file, chooses one window of data, makes and keeps an artwork, orders one
print without a wallet, and follows the delivery. All data on every board is synthetic.

## Relation to the Journey prototype
The project also holds `GeneratedArt Journey.dc.html`, its boards and `design_handoff_journey/`,
drawn separately (one night → one artwork → one pendant, 16 screens). Neither flow replaces the
other; the issue plan maps each Journey screen and GJ issue to `REL-nnn`. They disagree on four
points the owner decides before build:
- **First product:** a pendant (Journey) or one 30 × 40 cm print (this flow, D6).
- **Where the data travels:** a relay through our server that stores nothing (Journey) or the
  browser reading the provider directly with a one-shot grant (this flow, D3).
- **What is saved:** seed, settings, window metadata and a PNG (Journey) or an encrypted, unitless
  recipe with no dates (this flow, D4).
- **Payment surface:** a card field inside our page (Journey) or the payment provider's hosted page
  (this flow, D8).

States drawn here and not in Journey: the import path, the example guard, email sign-in and
account, expired and abandoned payment, order lookup without an account, refunds, operations,
and the 320 px check.

## About the design files
The `.dc.html` files listed below are **design references built in HTML** — working
prototypes showing intended look, copy and behavior, not production code. Recreate them in
the platform's existing environment (Jekyll templates and the vanilla TypeScript client in
`workers/api/client/`, bundled to `assets/js/`), matching the code style of the pages already
there. `support.js` is the prototype runtime and `release-kit.js` is a drawing helper for the
boards — never port either. Nothing in the prototypes calls a server: every state is switched
by a prop or by the "prototype · states" row at the foot of each page.

The files are not copied into this folder. They sit one level up, beside the older pages.

## Fidelity
**High-fidelity for layout, type, spacing, states and copy.** Recreate the screens as drawn,
at 1440, 390 and 320 px. Three things are placeholders on purpose and must not be copied as
values: amounts (`CHF 000.00`), ids (`GA-EXAMPLE-…`) and times ("Day 1 · 10:42", "example
time"). They come from the server. Blocks that show example data carry the tag
`EXAMPLE · NOT REAL DATA` and a hatch; the tag and the hatch are board furniture and do not
ship. Blocks tagged `NOT OPEN YET` do ship, with their sentence.

No shadows, no gradients, no rounded corners except status pills. `#E63946` is for marks,
bold numerals, borders and button fills only, never for body text and never for a state.
All other colour lives inside the artwork canvas.

## Design files
Flow pages (props on each: `screen`, `variant`, `layout` = `wide` | `phone` | `narrow`,
`motion` = `auto` | `still` | `live`):
- `../Release 1 Entry and Account.dc.html` — B1 · the three ways in, the example guard, keep, email code, account, privacy, maker sign-in kept separate (10 screens)
- `../Release 2 Connect and Window.dc.html` — B2 · consent, invite-only notice, leaving and returning from the provider, window picker, consent receipt, connections, import (8 screens)
- `../Release 3 Keep and Library.dc.html` — B3 · render, saving, kept, library, piece page with provenance, delete (6 screens)
- `../Release 4 Proof and Checkout.dc.html` — B4 · print option, placement, proof, delivery details, price, hand-off to payment, return, receipt, object previews (9 screens)
- `../Release 5 Orders and Delivery.dc.html` — B5 · order lookup, order list, order page and timeline, cancel, report a problem, certificate lookup (6 screens)
- `../Release 6 Operations.dc.html` — B6 · the operator workbench: queue, order, actions with a reason, audit log, money lists, not-found for people without a role (6 screens)

Sheets (static boards that import the pages above):
- `../Release Boards A.dc.html` — the happy path at 1440, in order, then the guest import path
- `../Release Boards B.dc.html` — the same path at 390, then a 320 px check of the six densest screens (`windows`, `details`, `quote`, `order/shipped`, `privacy`, `code`)
- `../Release Boards C.dc.html` — each recovery or blocked state beside its happy screen, then three tables: keyboard order, focus return, reduced motion

Shared scripts:
- `../release-kit.js` — draws the one synthetic artwork, the proof sheet and the window traces on every board (summary under Assets)
- `../bioart.js` — the project's existing art engine; the kit calls it
- `../ga-tokens.css` — the existing token set; see the two changes proposed below

Every caption under a board frame reads `issue IDs · route · contract`, the same three
values as the table at the end of this file.

## Design tokens
From `ga-tokens.css`, with two contrast changes used on every release page:
- Paper `#FAFAF7` · Ink `#0A0A0A` · Accent `#E63946` (marks, numerals at 700 weight and 16 px or larger, borders, button fills)
- Rule and border `rgba(10,10,10,0.12)` · Dashed border `rgba(10,10,10,0.35)` (borders only, never text)
- Mute text `rgba(10,10,10,0.66)` — **changed** from the token's `0.55`, which fails 4.5:1 at 12–14 px. Nothing lighter is used for text.
- State colours, for text and 3 px left borders: ok `#1F6F4A`, warn `#8A5800` (**changed** from `#A76A00`), error `#8C1D18`
- Type: Inter (text) / JetBrains Mono (labels, numbers, ids, buttons). h1 40 px / 1.05, weight 600, −0.02em (28 px at 390 and 320). Lede 16 px mute, max 62ch. Body 16 px, notices 14 px. Tabular numerals.
- Mono eyebrow: 12 px, 0.12em, uppercase, mute, with a bold accent numeral: `01 · Start`
- Route line above each eyebrow: mono 11 px mute, `route · /make/` (board furniture; does not ship)
- Spacing 8 / 16 / 24 / 32 / 48 / 64. 1 px rules. Radius 0, except 9999 px on status pills.
- Primary button: accent fill, **ink** text, mono 12 px 700 uppercase, 0.08em, padding 14 × 24, min-height 44 px. Secondary: 1 px ink outline, ink text. Disabled: 1 px dashed outline, mute text, and the reason written beside it in a `role="status"` line.
- Grid cells: `gap:1px` on a rule-coloured ground with paper children. Side panels: 1 px ink border, mono key and value rows.
- Notice: 1 px rule border plus a 3 px left border (ink = neutral, ok, warn, error), mono uppercase label, 14 px body, max 80ch.
- Selected card: 3 px accent top border. Active nav item: 2 px accent underline. Status pill: 1 px `currentColor` outline, mono 10 px uppercase.
- Not-open-yet block: 1 px dashed border, mono label `NOT OPEN YET`, one sentence.

Layout: content column max 1392 px with 24 px side padding at `wide`; two-column screens use
`minmax(0,1fr) 400px` (main and side panel) or `420px` artwork beside a panel. `phone` (390)
and `narrow` (320) are one column with 16 px gutters, full-width buttons and no horizontal
scroll. The prototypes pick the layout from a prop; in production use the site's breakpoints.

## Screens in "Release 1 Entry and Account.dc.html" (B1)
Site header on every consumer page (REL-107): the GA mark, `Make`; for a guest `Sign in`
(opens `/account/`); signed in: `Your pieces`, `Orders` and the account email (`Pieces` and
`Account` at 390 and 320). No wallet control and no token balance anywhere in this path.

### 1. `entry` — the three ways in
`/make/` · REL-106 · contract: none · variants: `default`
- Three cards in one row (stacked at 390 and 320), each with a mono tag, a title, two lines, a note and its own button. **Nothing is preselected.**
  - `Invite-only preview` · "Connect a wearable" · "Fitbit or Pixel Watch (signs in with Google)." · "Only invited accounts can connect for now."
  - `Open to everyone` · "Import a file" · "The file is read in this browser. It is not uploaded." · "No account needed to start."
  - `Example · not your data` · "Try an example" · "An example cannot be kept or ordered."
- Notice "Before you keep anything", then a four-cell "What happens next" strip: Choose a window, Watch it render, Keep it, Order a print, if you want one.
- Guest links below: "Sign in with your email", "Look up an order".
- Copy, verbatim: h1 "Choose how to begin." Lede: "A piece is drawn from one window of data, such as a night of heart rate or a workout. There are three ways in, and nothing is chosen for you." Notice: "Your data stays in this browser. Nothing derived from it has been sent to us."

### 2. `example` — the example guard
`/make/` · REL-106 · contract: `POST /v1/pieces` refuses a sample · variants: `default`
- A persistent band across the top for as long as the example is open: `Example · not real data` · "An example cannot be kept or ordered." · button "Use your own data".
- Artwork (420 px) beside an "About this example" panel. "Keep this piece" and "Make a print" are shown disabled (dashed) with the reason beside them.
- Copy, verbatim: h1 "This is an example piece." Panel row: "kept number · none · an example never gets one". Reason: "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it."

### 3. `keep` — the keep prompt
`/make/` · REL-102, REL-302 · contract: `POST /v1/session/guest`, `POST /v1/consents` · variants: `default`, `noconsent`
- Left: "What is stored" as two lists (Stored with us / Never sent to us), then "Your agreement" with two checkboxes that start empty, the email field and the primary button. Right: the piece, its key and value rows and a "Draft on this device" block with "Clear this device" (asks once before clearing).
- `noconsent` is the form as it loads: the button is dashed and the reason is written beside it. `default` is the form after the person has ticked both boxes.
- Copy, verbatim: h1 "Keep this piece." Statement: "Keeping stores a recipe: up to 600 unitless points that redraw this image. No times, no units, no device name. You can delete it at any time." Checkbox 1: "I agree that GeneratedArt stores the recipe for this piece so that it can be drawn again." with "This consent is recorded as keep_recipe. You can withdraw it in one action under Account, Privacy." Checkbox 2: "I confirm that I am 18 or older." Email help: "We send a 6-digit code to this address to sign you in. The code works for 10 minutes. There is no password." Panel rows: "number · preview 0x5EED · preview, not your kept number", "kept number · issued when you keep".

### 4. `code` — email code
`/account/` · REL-103 · contract: `POST /v1/auth/email/start`, `POST /v1/auth/email/verify` · variants: `default`, `wrong`, `expired`, `locked`
- **One** field for the six digits (`inputmode="numeric"`, `autocomplete="one-time-code"`, paste allowed, spaces ignored), never six boxes. Buttons "Continue" and "Send a new code"; "Use a different email address" opens an inline email field.
- Side panel "Waiting in this tab": the draft, with "Keep this tab open. When the code is accepted you return to the same piece, and it is kept." and the facts: 6 digits · 10 minutes · once · 5 tries per code.
- `wrong`: inline error under the field. `expired`: warn notice "This code has expired"; only "Send a new code" is offered. `locked`: error notice "Too many tries" — "After 5 tries a code stops working, so that it cannot be guessed. Send a new code to continue."
- Opened from "Sign in" in the header, the same screen starts with the email step: h1 "Sign in with your email."
- Copy, verbatim: h1 "Enter the 6-digit code." Under the email field, always: "We show the same message for every address, so this page cannot be used to find out who has an account."

### 5. `returned` — back on the same piece, kept
`/make/` · REL-103 · contract: none · variants: `default`
- The same piece, a `Kept` status line "Signed in as visitor@example.com", the kept number, and the actions "Make a print" (link to B4) and "Your pieces". Focus is back on the Keep control (drawn with its focus ring).
- Copy, verbatim: h1 "Signed in. Your piece is kept." Rows: "kept number · GA-EXAMPLE-K-0001", "preview number · no longer used", "consent · keep_recipe · recorded".

### 6. `otherdevice` — the link was opened on another device
`/account/` · REL-102 · contract: none · variants: `default`
- Warn notice "Your draft is in the other browser", three numbered steps to finish in the original tab, then the list of kept pieces on this account.
- Copy, verbatim: h1 "Return to your original tab." "Until a piece is kept, your data stays in the browser where you made it. Nothing derived from it has been sent to us, so there is nothing for this device to load."

### 7. `account` — account home
`/account/` · REL-109 · contract: `GET /v1/pieces`, `GET /v1/orders` · variants: `default`, `empty`
- Four cells: Your pieces, Orders, Connections, Privacy, each with a count, a summary and one link. A `NOT OPEN YET` block for passkeys and "Sign out".
- `empty`: "You have not kept a piece yet. A piece appears here after you keep it." and "No orders yet. An order appears here once a print has been paid for."

### 8. `privacy` — consents, withdrawal, delete account
`/account/privacy/` · REL-109, REL-309 · contract: `GET /v1/consents`, `POST /v1/consents/:id/withdraw`, `DELETE /v1/account` · variants: `default`, `withdrawn`, `deleteconfirm`, `liveorder`
- One block per consent (`make_artwork`, `keep_recipe`, `print_and_send_to_printer`): status pill, what it allows, recipients, where stored, how long kept, a "Withdraw" button with its effect written beside it, and "View the receipt".
- "This device": "Clear this device". A `NOT OPEN YET` block for the data download.
- `withdrawn`: ok notice "Consent withdrawn" naming what was deleted. `deleteconfirm`: three lists — "Deleted at once", "No order in progress", "Still kept afterwards" — a checkbox "I understand that this cannot be undone." and "Delete my account" (dashed until ticked). `liveorder`: the same, with a warn notice "Order GA-EXAMPLE-0001 is in production" and a fourth list "Kept until this order completes, plus the reprint window".
- Copy, verbatim (live order): "The print is already being made, so it will be finished and delivered. Before production starts, deleting cancels an order and refunds it; this order has passed that point. After deletion you can still follow it with the order number and your email." Still kept: "Order and tax records for the period the law requires, without the artwork or anything it was made from" · "A record of each consent given and withdrawn, under a random id that no longer points to you" · "Server logs for 7 days and backups for 30 days, after which they are overwritten".

### 9. `makers` — maker sign-in, kept separate
`/connect/` · REL-107 · contract: none · variants: `default`
- Two cards: "Sign in with a wallet" (makers) and "Sign in with your email" (making or buying a piece). **The only screen in the release that mentions a wallet.** It is not linked from Make, Checkout or Orders.
- Copy, verbatim: h1 "Making generative projects? Maker sign-in uses a wallet." "A maker wallet and an email account are not connected to each other. Signing in to one does not sign you in to the other."

### 10. `passkey` — optional prompt (after release)
`/account/` · REL-104 (P2) · contract: none · variants: `default`
- Shown under a `NOT OPEN YET` band. h1 "Sign in faster next time?" with "Add a passkey" and "Not now". Do not build for the first release.

## Screens in "Release 2 Connect and Window.dc.html" (B2)

### 1. `consent` — plain-language consent for reading one window
`/make/` · REL-302 · contract: `POST /v1/consents` · variants: `default`, `declined`
- Three short blocks (What is read / Where it goes / What is not kept), the stage statement, two unticked checkboxes, "Agree and continue" and "No thanks". Side panel "Consent in brief" as key and value rows. Link "See the consent receipt".
- `declined`: h1 "No connection was made." with two cards: "Import a file instead", "Try an example".
- Copy, verbatim: h1 "Read one window from your wearable." Statement: "We ask for read access to one window. Your browser reads it directly; we do not store a token or the data." Checkbox 1: "I agree that GeneratedArt may read one window I choose from my wearable account and use it in this browser to make an artwork." Checkbox 2: "I am 18 or older." with "self-declared · we do not ask for a date of birth".

### 2. `invite` — invite-only notice
`/make/` · REL-205 · contract: none · variants: `default`
- `NOT OPEN YET` block, a warn notice "This account is not on the preview list", and two cards under "What you can do now".
- Copy, verbatim: h1 "Connecting a wearable is invite-only for now." "Connect opens to everyone once the provider has approved our access. We do not have a date for that."

### 3. `leaving` — leaving notice
`/make/` · REL-203 · contract: `GET /v1/connect/:provider/start` · variants: `default`
- A numbered list of exactly three read permissions (Heart rate, Sleep, Exercise), each with one line on why. "Continue" and "Stay here". Side panel "What happens next" in five steps.
- Copy, verbatim: h1 "You are leaving for Google to sign in to Fitbit or Pixel Watch." "Not requested: location, write access, your profile, or access while you are away." "Opens Google in this tab. Check that the address bar shows a google.com address before you sign in." Step 5: "When the import is done, access ends and we ask Google to revoke it."

### 4. `returning` — back from sign-in
`/make/` · REL-205 · contract: `GET /v1/connect/:provider/callback`, `POST /v1/connect/:provider/token` · variants: `granted`, `partial`, `denied`, `error`, `expired`
- The Connect card with a status pill, one notice and **one** next action; a list "What Google returned" (each permission with allowed or not allowed) and three facts: "Read so far · Nothing", "Token · None stored by us", "Draft · Unchanged, in this browser". Focus returns to the Connect card.
- `granted`: "Connected. Now choose one window." → "Choose a window". `partial`: "Connected, with one permission missing." → "Choose from nights". `denied`: "Nothing was shared." → "Import a file instead". `error`: "The sign-in did not complete." → "Try again". `expired`: "That sign-in took too long." → "Start again".
- Copy, verbatim (`partial`): "What still works: your nights of heart rate can be listed and read. What does not: workouts cannot be listed. To include workouts, start Connect again and allow Exercise."

### 5. `windows` — window picker
`/make/` · REL-206, REL-204 · contract: none · variants: `default`, `nodevice`, `empty`, `partial`, `stale`, `timezone`
- A real list (`<ul>`; each row is one radio input of a single group, with its label) of nights and workouts. Each row: day, label, local time range with zone and UTC offset, duration, coverage **in words**, a status pill. No measured value appears anywhere on this page.
- The selected row shows: starts, ends, duration, coverage, signal, a line trace (canvas with a text alternative) and the trim controls — two labelled range inputs ("Start of the selection", "End of the selection") plus "Trim start" and "Trim end" button pairs (Earlier / Later), a text readout and "Reset trim". Then "Make the artwork". At `wide` the selection is a side panel; at 390 and 320 it opens inside the selected row.
- `partial`: warn notice "Partial coverage" — "Gaps stay gaps; nothing is filled in." `stale`: "The device has not synced … Sync the device app, then refresh." with "Refresh list"; the stale row cannot be used and says why. `timezone`: "This window crosses a time zone change. It starts in Europe/Zurich (UTC+1) and ends in Europe/London (UTC+0). The duration is elapsed time, and each end is shown in its own zone." `nodevice`: h1 "No device on this account." → "Connect with another account", "Import a file instead". `empty`: h1 "No nights or workouts yet." → "Refresh list", "Import a file instead".
- Copy, verbatim: h1 "Choose one window." Under the button: "Your browser reads this window when you continue. Your data stays in this browser. Nothing derived from it has been sent to us." Foot: "Times are local to where the device was, with the zone and its offset from UTC. No measured value is shown on this page."
- The same screen serves import and connect.

### 6. `receipt` — consent receipt
`/account/privacy/` · REL-302 · contract: `GET /v1/consents` · variants: `default`
- One block per purpose with Covers / Recipients / Stored / Kept for / Withdraw (or Asked). Side panel "This record": receipt id, policy version, text hash, age declaration, "Given as".
- Copy, verbatim: "A record of what you agreed to, in plain words. It holds no measured value: no heart rate, no times from your window and no device name." Purpose 3 recipients: "Our print partner (named here at launch). The print partner receives the image file, the print size, your name and delivery address. Nothing else. Payment is taken by our payment provider (named here at launch), which receives no artwork data."

### 7. `connections` — connections and disconnect
`/account/connections/` · REL-207 · contract: `DELETE /v1/connect/:provider` · variants: `connected`, `reconnect`, `disconnect`, `disconnected`
- One card for the wearable account with Access / Session / Kept pieces / Held by us / Token rows ("Token · None stored").
- `disconnect`: three numbered effects, then a required choice for the kept piece with **nothing chosen**: "Keep it" or "Delete it". "Disconnect" stays dashed until one is chosen. `disconnected`: ok notice "Access revoked". `reconnect`: "Access has ended … Nothing is lost: kept pieces stay kept."
- Copy, verbatim: "Where a provider's terms require kept pieces to be deleted on disconnect, we say so here and this choice is not offered."

### 8. `import` — import a file
`/make/` · REL-208, REL-209b · contract: none · variants: `default`, `progress`, `columns`, `unreadable`, `toolarge`, `nosignal`, `applelarge`
- `default`: a drop zone at `wide` ("Drop a file here"), a file button at 390 and 320 ("Choose a file from this phone"); accepted types `.csv · .json · .tcx · .gpx · .fit · Apple Health export.zip`; the size limit for this device.
- `progress`: file name, percent, rows read, a status line and "Cancel" ("Cancelling discards what has been read. Nothing is kept and nothing is uploaded."). `columns`: radio lists for the time column and the signal column, described by what each column looks like, never by its values. `unreadable`, `toolarge`, `nosignal`: one notice each with "What to try" and "Choose another file". `applelarge`: "Too large for this phone … Use a computer." with three steps.
- Copy, verbatim: h1 "Import a file." "200 MB on a computer, 50 MB on a phone. A larger file is refused before any reading starts." Workout files: "We read heart rate and time only; route and location are ignored."

## Screens in "Release 3 Keep and Library.dc.html" (B3)

### 1. `render` — the piece renders
`/make/` · REL-304 · contract: none · variants: `default`, `still`
- Artwork (420 px wide, 3:4) with a status line, a motion button, the text description, and a panel "This piece". Capture works at any moment; "Keep this piece" is dashed until a frame is captured.
- Motion button: "Stop motion" while drawing, "Draw again" when finished, "Play the drawing" in the still version ("Plays once, about 11 seconds. Nothing moves until you ask.").
- `still` is the reduced-motion version: the finished frame, no pulsing square, status "Reduced motion is on. The finished piece is shown without animation."
- Copy, verbatim: h1 "Here is your piece." "preview number · preview 0x5EED · preview, not your kept number" — "This number is made in this browser so you can tell drafts apart. Your kept number is issued when you keep the piece, and it will be different."

### 2. `saving` — keep in four steps
`/make/` · REL-305 · contract: `POST /v1/pieces` · variants: `saving`, `failed`, `offline`
- An ordered list: 1 Consent recorded → 2 Recipe encrypted → 3 Number issued → 4 Preview stored, each with a text status (done, running, waiting, failed).
- `failed`: error notice "Save failed at step 3 of 4" with "Retry" and "Back to the piece". `offline`: warn notice "No connection" — "We do not retry on our own." with "Try again".
- Copy, verbatim: h1 "Keeping your piece." / "The piece was not kept." / "You are offline. The piece is not kept yet." Failure: "No number was issued, so no piece was created and nothing of the recipe was stored. Your consent stays on record, so you will not be asked again. Retry sends the same piece once more."

### 3. `kept` — kept confirmation
`/pieces/view/` · REL-303, REL-305 · contract: none · variants: `default`
- Artwork, `Kept` status, the kept number set large in mono, key and value rows, "Make a print" (link to B4) and "Your pieces".
- Copy, verbatim: h1 "Your piece is kept." "The server issued this number when you kept the piece. It is shown here and in your library, and never in a link, a file name, a receipt or an email." "A print is optional. The piece stays in your account either way."

### 4. `library` — your pieces
`/pieces/` · REL-306 · contract: `GET /v1/pieces` · variants: `default`, `empty`
- A grid of kept pieces (artwork, kept number, source line, "Open", "Make a print") and **one example card**, hatched and tagged, with "Make a print" disabled and "Use your own data".
- `empty`: "No kept pieces." and "Looking for a draft?" — "A piece you have not kept stays in the browser where you made it, for up to 30 days."

### 5. `piece` — piece page with provenance
`/pieces/view/` · REL-306 · contract: `GET /v1/pieces/:id` · variants: `default`, `mismatch`
- Artwork and description; a Provenance panel: source class, signal kind, duration band, coverage band, style, engine version, current engine, capture time. A "Stored" panel and a "Prints" block. Actions "Make a print" and "Delete this piece".
- `mismatch`: neutral notice "Engine updated" — "This piece renders with engine 1.0.0. The current engine is 1.1.0. We loaded engine 1.0.0 for this page, so the piece looks the same as when you kept it, and a print uses engine 1.0.0 too."
- Copy, verbatim: "No dates and no measured values are stored with this piece. The start and end of the window, the heart rate values, their units and the name of your device never reached us." "The capture time is a position in the drawing, not a time of day."

### 6. `delete` — delete a piece
`/pieces/view/` · REL-305, REL-309 · contract: `DELETE /v1/pieces/:id` · variants: `confirm`, `liveorder`, `deleted`
- "What deleting does" in lists: Deleted at once / (No order uses this piece | Kept until this order completes, plus the reprint window) / Still kept afterwards / After that. A checkbox "I understand that this cannot be undone.", then "Delete piece" (dashed until ticked) and "Keep the piece".
- `liveorder`: warn notice "Order GA-EXAMPLE-0001 is in production". `deleted`: ok notice and three lists (Removed now / Still kept / Not affected).
- Copy, verbatim: "The record that you agreed to keep a recipe. Deleting a piece does not withdraw that consent; you can withdraw it under Privacy."

## Screens in "Release 4 Proof and Checkout.dc.html" (B4)
Screens 1–6 carry a step line: `01 · Print`, `02 · Placement`, `03 · Proof`, `04 · Delivery`,
`05 · Summary`, `06 · Payment`. At `wide` the earlier steps are links; at 390 and 320 it is
one line of text.

### 1. `option` — the one print
`/pieces/proof/` · REL-401 · contract: `GET /v1/catalog` · variants: `default`, `unavailable`
- The piece beside one selected card: Giclée print · 30 × 40 cm (12 × 16 in) · Cotton rag, matte · availability pill · price. A "What happens next" list and a `NOT OPEN YET` block for a second size. Button "Place the artwork".
- `unavailable`: warn notice, the button dashed with its reason, and "Check again".
- Copy, verbatim: h1 "One print, made from your piece." "Tax included. Shipping is added once you give a delivery address." "Example amounts · the server sets every price". Unavailable: "Our print partner cannot make this size at the moment. We do not take an order we cannot send to print."

### 2. `placement` — place the artwork on the sheet
`/pieces/proof/` · REL-308 · contract: none · variants: `default`
- The 3:4 sheet (300 × 400 mm) with a solid trim line and a dashed safe-area line 5 mm inside it; parts outside the trim show faint. Controls in labelled groups: Move (Left, Up, Down, Right), Step (1, 5, 10 mm), Scale (Smaller, Larger; 50% to 200%), Start from (Fill the sheet, Border all round, Centre). A text readout of the position: artwork size, left edge, top edge, scale, result.
- Notices by result: "A paper border will show", "Part of the artwork is cut off", "This is not the placement in Proof 1".
- Copy, verbatim: h1 "Place the artwork on the sheet." "The position is also written out in words, so you do not have to judge it by eye." Keys: "With focus on any button in this group: arrow keys move by the step, Shift with an arrow moves 10 mm, plus and minus change the scale, 0 resets."

### 3. `proof` — render and approve the proof
`/pieces/proof/` · REL-307, REL-308 · contract: `POST /v1/pieces/:id/proofs`, `POST …/proofs/:pid/approve` · variants: `queued`, `ready`, `failed`, `changed`
- `queued`: the placement preview and four text steps (Placement saved → Waiting in the render queue → Rendering at full print size, 3600 × 4800 px → Checking the file against your preview). "Check for the proof", "Change the placement". `ready`: the proof on the sheet with trim and safe-area toggles, a facts panel, "What to check", the checkbox **"I have checked the crop and edges"** and "Approve and continue" (dashed until ticked). `failed`: error notice with "Try again". `changed`: the old proof ("Out of date") beside the new placement ("Not proofed") with "Render a new proof" and "Use the proofed placement".
- Copy, verbatim: h1 "Check the proof before you order." "This is the file the print is made from, shown on the sheet. Look at the crop and the edges. When you approve it, it is fixed: the print partner gets exactly this image." "Approving fixes Proof 1. It is never changed afterwards. To change the placement later, you render and approve a new proof." Queued: "Nothing is charged for a proof."

### 4. `details` — contact and delivery address
`/checkout/` · REL-402, REL-408 · contract: `POST /v1/quotes` · variants: `default`, `errors`, `unshippable`
- Labelled fields with help text under each: Email, Full name, Street and number, Apartment, floor or c/o (optional), Postal code, Town or city, Region (optional), Country (a `<select>`). Side panel "Your order so far".
- `errors`: an error summary at the top that lists each problem (field name and message); each item moves focus to its field. An inline error sits under each field. `unshippable`: warn notice under Country: "We do not deliver to … yet".
- Copy, verbatim: h1 "Where should the print go?" "We need a contact and a full delivery address before we can show a price with shipping and tax. Nothing is charged on this page." "The print partner receives the image file, the print size, your name and delivery address. Nothing else. Your card details go only to our payment provider, on its own page." Button "See the full price".

### 5. `quote` — order summary
`/checkout/` · REL-402 · contract: none · variants: `default`, `expired`
- The item, a price table (print, shipping, tax "Included in the amounts above", total), the delivery window, "Valid until" with the zone, the address and contact with "Change the address", three policy links (sale terms, returns, shipping and duties) and the total with "Continue to payment".
- `expired`: warn notice "This price has expired"; the old amounts stay for comparison; "Continue to payment" is dashed and "Get a new price" is the primary button. After renewing: ok notice "New price made".
- Copy, verbatim: h1 "Check the order before you pay." "Production starts 30 to 60 minutes after payment. Until then you can cancel from the order page and get a full refund." "Print, tracked shipping and tax. There is nothing to add later."

### 6. `handoff` — leaving for payment
`/checkout/` · REL-403 · contract: `POST /v1/orders` · variants: `default`
- The amount, two cells (On the payment page / When you come back), four "Good to know" lines, "Go to payment" and "Stay here". Side panel with amount, order number, "Paid to", "Price valid", "You return to".
- Copy, verbatim: h1 "You are leaving for our payment provider's secure page." "Paying twice is not possible. One order and one payment page are made, even if you press the button twice or open this page in two tabs." "The payment provider does not get the artwork. It receives the amount, the name of the item, and the contact and delivery details it needs to take the payment." Paid to: "GeneratedArt, through our payment provider (named here at launch)".

### 7. `returned` — back from payment
`/checkout/return/` · REL-403, REL-404 · contract: `GET /v1/orders/:id` · variants: `paid`, `pending`, `declined`, `expired`, `abandoned`
- One result notice (focus lands on it), the next actions, and an order panel with "Read from · The order record on our server". The state is read from the server, never from the address the page was opened with.
- `paid`: "Payment received. Your print is ordered." → "View the receipt", "Track this order". `pending`: **"We are confirming with the bank. You do not need to pay again."** — no pay button while waiting; "Check now". `declined`: "The payment did not go through." → "Try again". `expired`: "The payment page timed out." → "Open a new payment page". `abandoned`: "Your order is saved. It is not paid yet." → "Resume payment", "Cancel this order".
- Copy, verbatim (`declined`): "A new payment page opens; the old one is closed first, so there is never more than one."

### 8. `receipt` — durable receipt
`/orders/view/` · REL-405 · contract: none · variants: `default`
- Order number, placed, status, seller; the item with its approved proof; the amounts table; "Deliver to"; "What happens next"; "Track this order", "Print this page"; a panel "What the print partner receives".
- Copy, verbatim: "The print partner receives the image file, the print size, your name and delivery address. Nothing else." "Our print partner (named here at launch) prints and ships the order. It does not receive your email address, the data the piece was made from, or the recipe that redraws it." "The key in the link is exchanged for a sign-in and then removed from the address bar."

### 9. `objects` — other objects are previews
`/objects/` · REL-401 · contract: none · variants: `default`
- The print as the one orderable thing, then preview cards, each tagged `PREVIEW · CANNOT BE ORDERED` with a `NOT OPEN YET` line and no price. The band that sits at the top of every object page is drawn below.
- Copy, verbatim: h1 "Other objects are previews for now." "This page shows how a piece could look on this object. It is a preview: it has no price and no order button. The print is the one thing you can order today."

## Screens in "Release 5 Orders and Delivery.dc.html" (B5)

### 1. `lookup` — find an order without an account
`/orders/lookup/` · REL-105 · contract: `POST /v1/orders/lookup` · variants: `default`, `sent`, `code`
- `default`: Order number and Email address, "Send me a code". `sent`: the same answer for every input, the details entered, "Enter the code", "Send again". `code`: one 6-digit field, "Open my order".
- Copy, verbatim: "We answer in the same way whether or not an order matches, so this page cannot be used to test order numbers or email addresses." "The delivery address is masked. You see the town and the country, never the street, the postal code or the full name." "A code opens this one order on this device. It does not sign you in, and it does not show other orders."

### 2. `orders` — order list
`/orders/` · REL-504 · contract: `GET /v1/orders` · variants: `default`, `empty`
- A list of rows: order number, item, status pill, last update, total, "Open order". Three help cells below. `empty`: h1 "No orders yet." with "Your pieces" and "Look up an order".

### 3. `order` — order page and timeline
`/orders/view/` · REL-504, REL-406, REL-410, REL-506a · contract: `GET /v1/orders/:id` · variants: `hold`, `production`, `shipped`, `delivered`, `attention`, `reprint`, `cancelled`, `refundpending`, `refunded`, `refundfailed`
- A status line (pill, one sentence, order number, last update), one state notice with the action for that state, then three columns: the artwork with its description, the **timeline as an ordered list** (each step: numeral, title, a text status such as Done, Now, Next, Needs you, Paused, Waiting, Failed, the time, one sentence), and the order panel (items, tracked shipping, tax, total, "Deliver to" masked as `E. P. · Example Town · Switzerland`, "What our print partner has").
- Per state: `hold` "Paid. Production starts shortly." → "Cancel this order". `production` "Your print is being made." → cancel shown as not available, with the reason. `shipped` "Your print is on its way." → "Track the parcel" (carrier's page, new tab), "Estimated delivery … An estimate, not a promise." `delivered` "Delivered." — "This is the carrier's report, not an estimate." → "Report a problem", "See the certificate". `attention` "We need a corrected address." → an inline address form, "Save and resubmit", "Ask for a refund instead". `reprint` "A reprint is being made." — "Reprint · no charge". `cancelled`, `refundpending` ("Your refund is on its way."), `refunded` ("Refunded in full.", with a refund reference), `refundfailed` ("The refund did not go through." — "This is ours to fix. You do not need to pay again or order again.").
- Opened with an emailed code, a band reads "Opened with an emailed code. This session shows this one order only." with "End this session".

### 4. `cancel` — cancel an order
`/orders/view/` · REL-406 · contract: `POST /v1/orders/:id/cancel` · variants: `confirm`, `refused`
- `confirm`: three cells (The print / Your money / Your piece), a warn notice "Only while the order is on hold", "Cancel order and refund", "Keep my order". `refused`: error notice "Not cancelled" and three numbered next steps.
- Copy, verbatim: h1 "This order can no longer be cancelled." "Nothing has changed. You have not been refunded, and the order continues. The reason: the print file was already with our print partner when you asked."

### 5. `problem` — report a problem
`/support/` · REL-504, REL-507 · contract: none · variants: `default`, `sent`
- The order it is about; a reason as radio buttons (It arrived damaged / The print has a fault / It is not what I ordered / It has not arrived / A refund has not reached me / Something else); "What happened" (textarea with a count); "Photos · optional" (up to 4, JPEG, PNG or HEIC, 10 MB each, each removable); "Where we reply"; "Send report". Side panel "What happens next" in three steps.
- `sent`: ok notice "Report GA-EXAMPLE-R-0001 · received" and a summary of what was sent.
- Copy, verbatim: "Keep the print and its packaging. Do not send anything back before we ask; we tell you if we need it."

### 6. `certificate` — certificate lookup
`/verify/` · REL-508 · contract: none · variants: `default`, `found`, `notfound`, `notissued`
- One field "Certificate number" and "Check certificate"; two lists beside it: "A certificate shows" and "It never shows".
- `found`: title, certificate id, status Valid, "edition · 1 of 1 · one print exists", print, size, paper, order month, issued by. `notfound`: "No certificate has this number." `notissued`: `NOT OPEN YET` — "Certificates are not issued yet."
- Copy, verbatim (it never shows): "The date or time of the data the piece was made from." · "Any measured value." · "Any number derived from data, including the kept number." · "A device or account name." · "The buyer's name, email or address."

## Screens in "Release 6 Operations.dc.html" (B6)
Operator header: `Operations` · `Orders` · `Money` · `Audit log` and a line naming the signed-in
operator and role. Two roles: **operations** and **support**. No screen shows a recipe, a
source window, a kept number or anything measured from a person.

### 1. `queue` — orders that need a person
`/admin/orders/` · REL-509 · contract: `GET /v1/admin/orders` · variants: `default`, `empty`
- Four summary cells (Need a person / Waiting longest / Runs out first / List rebuilt every 5 min), a filter group "Raised by" (All, Print partner, Customer, Payment), an order-number search, and a table: Order, State, Why it is here, Waiting, Next automatic step, Open. At 390 and 320 each row becomes a stacked card with its labels.
- `empty`: "Nothing needs a person right now." with "Check again".

### 2. `order` — order page for operators
`/admin/orders/view/` · REL-509 · contract: none · variants: `default`
- Main column: why the order is here (and what the customer wrote), Events, Payment, Print jobs, "What the print partner received". Side column: Actions (each button with a note on who may use it), Snapshot ("Written once when the order was created. It cannot be edited; a correction is a new event."), Print file, "Not on this page".
- The print file is not shown: `NOT OPEN YET` — "Operators cannot open the print file, so this page shows no image. Whether staff may look at an artwork is still being decided." The page after a yes (hidden by default, "Show the print file" writes an audit entry) is drawn behind a footer switch.

### 3. `action` — action with a required reason
`/admin/orders/view/` · REL-509 · contract: `POST /v1/admin/orders/:id/actions` · variants: `refund`, `cancel`, `reprint`, `resend`, `forbidden`
- A dialog (`role="dialog"`, max 720 px; a full page at 390 and 320) with the action's choices, a **required reason** (at least 10 characters, with a count), an optional "Email the customer", a list "What happens when you confirm", and the confirm and close buttons. After confirming, the audit entry is shown.
- `refund`: full or part amount, a cause. `cancel`: who asked; on hold it is a clean cancel, after submission it is a request to the print partner. `reprint`: what went wrong; same proof, same address. `resend`: which email. `forbidden`: error notice "Not allowed · nothing was changed", the two role lists, and a hand-over form with a required note.
- Copy, verbatim: "At least 10 characters. It is written to the audit log, where other operators read it. Do not paste customer messages, addresses or card details." "One refund row is written and sent to our payment provider under that row's key. Confirming twice cannot refund twice." Forbidden: "Refunds, cancellations and reprints need the operations role. The server refused the request and wrote the attempt to the audit log."

### 4. `audit` — audit log
`/admin/audit/` · REL-509 · contract: none · variants: `default`
- Four facts (Entries / Edits and deletes: none / Reason: required / Artwork inputs: never), filters by kind (All, Refunds, Cancels, Reprints, Emails, Roles, Refused), an order-number search, and a table: Entry, Time, Actor and role, Action, Reason, Before and after. The support role sees a refusal instead of the log.

### 5. `queues` — money lists
`/admin/orders/` · REL-407b, REL-410 · contract: none · variants: `default`
- Three lists with counts: "Refunds that failed or take too long", "Disputes", "Daily match". Each row: reference, amount, pill, What happened, Next step, Open.
- Copy, verbatim: "A refund is one row with one key, so retrying cannot pay twice, and the refunds of an order never add up to more than was captured." "While one is open, a refund could pay the customer twice, so refunds and unsent print jobs are blocked."

### 6. `denied` — no role
`/admin/` · REL-509 · contract: none · variants: `default`
- The ordinary public not-found page with status 404: "Page not found." No sign-in prompt and no word about operations.

## Interactions & behavior
**State persistence**
- Before Keep, the draft (recipe and step) lives in this browser only, for 30 days, with a "Clear this device" control on `keep` and `privacy`. The server holds the path, the style and the step, never anything derived from the data. Reload, Back and sign-in restore the same piece.
- The email code is entered in the tab that holds the draft. A link opened elsewhere before Keep shows `otherdevice`; it never tries to load the draft.
- A proof is saved with its piece and placement; leaving `proof/queued` loses nothing. An approved proof is fixed; any change of placement shows `proof/changed`.
- A price is valid until the time shown and is used once. Contact and address survive an expired price.
- Every payment outcome leaves a saved order. `/checkout/return/` renders from `GET /v1/orders/:id` and polls while pending; it shows nothing for a forged address.
- The receipt link's key is exchanged by POST and removed from the address bar. A lookup code opens one order on one device for one session.
- In the prototypes, `screen` and `variant` props seed the state and every control calls `setState`; a board that changes the props re-seeds the page.

**Focus management** (also tabled on Boards C)
- A step change puts focus on the new screen's `<h1 tabindex="-1">`.
- Back from the provider (`returning`, all five variants): focus on the Connect card. Back from sign-in (`returned`): focus on the Keep control. Back from payment (`returned` on B4): focus on the result notice.
- A failed submit moves focus to the error summary (`details/errors`), whose items move focus to their fields; a single bad field keeps focus in that field (`code/wrong`, lookup, certificate).
- Pressing a blocked primary action moves focus to what unblocks it: the approve checkbox on `proof/ready`, "Get a new price" on `quote/expired`, the notice on `option/unavailable`.
- A notice that replaces the content of a step takes focus: price expired or renewed, country not deliverable, proof failed or changed, print unavailable.
- Opening a confirmation moves focus into it; cancelling returns focus to the control that opened it ("Delete account", "Delete this piece", "Cancel this order", an operator action button). After a destructive action, focus lands on the result heading or notice.
- Placement: after a preset or reset, focus stays on the control and the readout (`role="status"`, polite) announces the new position.
- Operator dialog: focus moves in on open, the page behind is inert, Escape closes it, and focus returns to the button that opened it. After confirming, focus lands on the result notice, which shows the audit entry.

**Reduced motion**
- `still = motion === "still" || (prefers-reduced-motion: reduce && motion !== "live")`.
- Still: every artwork is drawn once as its finished frame; no pulsing square beside a status; saving and proof steps change text only. `render` offers "Play the drawing", which plays once (about 11 s) on request.
- Not still: only `render` animates. Every other screen shows the finished frame, so the piece is identical from the picker to the order page. "Stop motion" is always available while drawing.
- No transition is needed to understand a state change; every change is also written in a `role="status"` or `role="alert"` line.

**Keyboard**
- Everything is a native `<button>`, `<a href>`, `<input>`, `<select>` or `<textarea>` in DOM order; no positive `tabindex`. Tab order for `windows`, `details` and `proof` is tabled on Boards C.
- Window picker: one radio group — Tab enters it, arrow keys move between windows, and a window that cannot be used is disabled with its reason in the row. Trim: two range inputs (arrow keys move one step; `aria-valuetext` reads the clock time and zone) and the Earlier / Later buttons do the same without a slider.
- Placement: with focus on any Move or Scale button — arrow keys move by the chosen step, Shift + arrow moves 10 mm, `+` and `−` scale, `0` centres. Every key has a button.
- Code fields accept paste and ignore spaces; Enter submits.
- Operator dialog: Escape closes; the reason field is required before the confirm button is active.

**Other rules**
- A disabled primary action is never silent: it is dashed, and a `role="status"` line beside it says what is missing.
- Leaving the site is always announced first (`leaving`, `handoff`) with a "Stay here" button. Carrier tracking says it opens in a new tab.
- Failures are specific and calm, in place, never a toast. Each has exactly one primary next action.
- Example pieces: the `Example` label stays on every step, and Keep, Make a print and checkout are refused in the UI and by the server.

## Accessibility
- One `<h1>` per screen. Lists are lists: windows, orders, the timeline (`<ol>`), "what happens next" steps. Operator tables use table roles with column headers; at 390 and 320 each cell carries its label.
- Every field has a `<label for>`, help text joined with `aria-describedby`, and `aria-invalid` plus an inline `role="alert"` message on error. Required is the default; optional fields say "(optional)" in the label.
- Every artwork canvas has `role="img"`, an `aria-label` (title and series label) and a **visible text description** under it. Traces and the proof sheet have text alternatives (the window summary; the placement readout).
- Status is never colour alone: each pill has a word, each timeline step a written status, each notice a label.
- Text contrast is at least 4.5:1 on paper; see the two token changes above. Accent is never used for body text.
- Targets are at least 44 px high at every width. At 390 and 320 buttons are full width and nothing scrolls sideways.
- Decorative SVG is `aria-hidden`; icon-only buttons have an `aria-label`.
- Times are written with their zone and UTC offset; coverage and signal quality are written in words.
- Focus indicator: a 2 px ink outline with an offset on every control (drawn on `returned`).
- Not drawn on the boards, still required by REL-602: the visible skip link in the shared layout.

## Assets
No raster assets. The GA mark is inline SVG — lift the paths from any release page's header.
Fonts: Inter and JetBrains Mono (Google Fonts in the prototypes; self-hosted in production,
REL-202).

**The kit — `../release-kit.js`** (board helper; do not port). It sets `window.GARelease`:
`mount(canvas, { still, mode, fit })`, `unmount`, `progress`, `proof(canvas, { crop, showTrim, showSafe })`,
`placement(crop)`, `trace(canvas, windowIndex, { from, to })`, `windows` (six synthetic windows:
ok, ok, partial, ok with a zone change, stale, empty), `PIECE`, `PRINT`, `RECIPE`, `SERIES`.
In production the artwork comes from the versioned engine (REL-304) and the proof from the
stored print master (REL-307).

**The one synthetic artwork.** Every board shows the same piece so that it can be followed
from the window picker to the order page:
- Title "Synthetic night 01" · label "Synthetic series · not real data" · source line "Overnight heart rate · 7–8 h · full coverage" · "engine 1.0.0"
- Made from a generated series (`BioArt.series`, seed `0x5EED`, 480 points, 12 bins), BioArt kind `flow`, drawn at 720 × 960, 340 frames; frame 340 is the piece. Portrait 3:4.
- Description, shown under every artwork: deep blue, teal and magenta strokes on pale paper with burnt orange at both edges, dense on the left and opening to paper on the right (full text in `GARelease.PIECE.description`).
- Example ids from the kit: preview `preview 0x5EED` · kept number `GA-EXAMPLE-K-0001` · order `GA-EXAMPLE-0001` · certificate `GA-EXAMPLE-C-0001` · email `visitor@example.com`. Set on the pages: report `GA-EXAMPLE-R-0001` · refund `GA-EXAMPLE-RF-0001` · tracking `EXAMPLE-TRACK-0001` · consent receipt `GA-EXAMPLE-CONSENT-0001`
- Print: "Giclée print" · "30 × 40 cm (12 × 16 in)" · "Cotton rag, matte" · price `CHF 000.00` · shipping `CHF 00.00` · total `CHF 000.00` · "Example amounts · the server sets every price"

## Retire list (flagged, do not design forward)
These release pages replace the consumer path drawn in `../GeneratedArt Moments.dc.html`
(steps 1–5) and `../GeneratedArt Wearables.dc.html`. The older pages stay in the project as
history. Do not build from them, and remove the same patterns from `/make/` where they shipped.

| Retired in the older pages | Why | Replaced by |
|---|---|---|
| **Instant confirmed payment.** Moments step 5: pressing Pay shows "Order … · confirmed" in the same tab at once | Payment is confirmed by the server after the provider reports it, and can be pending, declined, expired or abandoned | B4 `handoff` → `returned` (five variants) → `receipt` |
| **Wallet-only hand-over.** Wearables: the object is released only against "the wallet signature that owns token …", on pickup and on delivery; a wallet is assumed for the account | The buying path has no wallet | Email account (B1 `keep`, `code`), tracked delivery (B5 `order`); wallets only on B1 `makers` |
| **Real-looking ids.** `GA-M-0512`, `GA-W-0418`, `GA-CERT-W-0418-…`, token numbers with a shortened wallet address | A board id must not look like a real order, certificate or address | `GA-EXAMPLE-…` values from the kit |
| **Venue pickup.** Wearables hand-over option "gallery pickup" with a street address, opening hours and a 90-day hold; a named carrier with a declared value | No physical venue; tracked shipping only; partners appear by role | B4 `option` ("Sent with tracked delivery only."), B5 `order/shipped` |
| **Default sample selection.** Moments opens with a wearable account and a sample window already selected, and the sample flows into objects and checkout | A sample must be a choice, labelled, and never orderable | B1 `entry` (nothing preselected), `example` (guard on every step, refused by the server) |
| **Local-only claims that stop being true.** "parsed in this tab; the file never leaves it", "The window is read once on this device when you continue. Nothing about you is stored.", "Contributed signal · never leaves this screen", "signal stays on this side · seed and artwork go on-chain" | True only before Keep. After Keep a recipe is stored; at order the print partner receives the image, name and address | The four stage statements in the copy rules, one per stage, on B1 `entry`, B2 `consent`, B1 `keep`, B4 `details` |
| Stored raw signal with a retention switch; a public 32-bit seed "one-way hash" as the artwork's identity | Raw series never reach the server (D3); the number is a server HMAC over the recipe and is never public (D4) | B3 `kept`, `piece` (provenance bands only) |
| Token balance and render cost in tokens on the consumer path; "Also mint the edition" in checkout | Not part of buying a print | Removed (REL-106); makers keep their own surfaces |
| Client-side price table and several objects selected for one checkout | Prices come from the server catalogue; one print for now | B4 `option` (`GET /v1/catalog`), `objects` (previews, no price) |
| Voice intake and its consent toggles | No consent class or storage rule exists (D15) | Hidden in the first release |
| Measured values on screen (coverage percent, sample counts, noise in dB) and body-state wording | No measured value and no body interpretation in the UI | B2 `windows`: coverage and signal in words |
| Other wearable brands shown as connectable | One provider at release, invite-only | B2 `invite`, `connections` ("Other wearable accounts · Not open yet") |
| Certificate that carries the seed, the model version and a token | A certificate shows no number derived from data | B5 `certificate` |

Still on the retire list from the earlier handoff: `shop/**`, `_shop_items/**`, `portfolios/**`,
`_portfolio/**`, `home-pages/**`, `elements/**`, `features/**`.

## Board to issue map
Contract "none" means the screen adds no call of its own. Variant ids are the values of the
`variant` prop.

| Page | Screen | Variants | Route | Issue IDs | Contract |
|---|---|---|---|---|---|
| B1 Release 1 Entry and Account | `entry` | `default` | `/make/` | REL-106 | none |
| B1 | `example` | `default` | `/make/` | REL-106 | `POST /v1/pieces` refuses a sample |
| B1 | `keep` | `default`, `noconsent` | `/make/` | REL-102, REL-302 | `POST /v1/session/guest`, `POST /v1/consents` |
| B1 | `code` | `default`, `wrong`, `expired`, `locked` | `/account/` | REL-103 | `POST /v1/auth/email/start`, `POST /v1/auth/email/verify` |
| B1 | `returned` | `default` | `/make/` | REL-103 | none |
| B1 | `otherdevice` | `default` | `/account/` | REL-102 | none |
| B1 | `account` | `default`, `empty` | `/account/` | REL-109 | `GET /v1/pieces`, `GET /v1/orders` |
| B1 | `privacy` | `default`, `withdrawn`, `deleteconfirm`, `liveorder` | `/account/privacy/` | REL-109, REL-309 | `GET /v1/consents`, `POST /v1/consents/:id/withdraw`, `DELETE /v1/account` |
| B1 | `makers` | `default` | `/connect/` | REL-107 | none |
| B1 | `passkey` | `default` | `/account/` | REL-104 (after release) | none |
| B2 Release 2 Connect and Window | `consent` | `default`, `declined` | `/make/` | REL-302 | `POST /v1/consents` |
| B2 | `invite` | `default` | `/make/` | REL-205 | none |
| B2 | `leaving` | `default` | `/make/` | REL-203 | `GET /v1/connect/:provider/start` |
| B2 | `returning` | `granted`, `partial`, `denied`, `error`, `expired` | `/make/` | REL-205 | `GET /v1/connect/:provider/callback`, `POST /v1/connect/:provider/token` |
| B2 | `windows` | `default`, `nodevice`, `empty`, `partial`, `stale`, `timezone` | `/make/` | REL-206, REL-204 | none |
| B2 | `receipt` | `default` | `/account/privacy/` | REL-302 | `GET /v1/consents` |
| B2 | `connections` | `connected`, `reconnect`, `disconnect`, `disconnected` | `/account/connections/` | REL-207 | `DELETE /v1/connect/:provider` |
| B2 | `import` | `default`, `progress`, `columns`, `unreadable`, `toolarge`, `nosignal`, `applelarge` | `/make/` | REL-208, REL-209b | none |
| B3 Release 3 Keep and Library | `render` | `default`, `still` | `/make/` | REL-304 | none |
| B3 | `saving` | `saving`, `failed`, `offline` | `/make/` | REL-305 | `POST /v1/pieces` |
| B3 | `kept` | `default` | `/pieces/view/` | REL-303, REL-305 | none |
| B3 | `library` | `default`, `empty` | `/pieces/` | REL-306 | `GET /v1/pieces` |
| B3 | `piece` | `default`, `mismatch` | `/pieces/view/` | REL-306 | `GET /v1/pieces/:id` |
| B3 | `delete` | `confirm`, `liveorder`, `deleted` | `/pieces/view/` | REL-305, REL-309 | `DELETE /v1/pieces/:id` |
| B4 Release 4 Proof and Checkout | `option` | `default`, `unavailable` | `/pieces/proof/` | REL-401 | `GET /v1/catalog` |
| B4 | `placement` | `default` | `/pieces/proof/` | REL-308 | none |
| B4 | `proof` | `queued`, `ready`, `failed`, `changed` | `/pieces/proof/` | REL-307, REL-308 | `POST /v1/pieces/:id/proofs`, `POST …/proofs/:pid/approve` |
| B4 | `details` | `default`, `errors`, `unshippable` | `/checkout/` | REL-402, REL-408 | `POST /v1/quotes` |
| B4 | `quote` | `default`, `expired` | `/checkout/` | REL-402 | none |
| B4 | `handoff` | `default` | `/checkout/` | REL-403 | `POST /v1/orders` |
| B4 | `returned` | `paid`, `pending`, `declined`, `expired`, `abandoned` | `/checkout/return/` | REL-403, REL-404 | `GET /v1/orders/:id` |
| B4 | `receipt` | `default` | `/orders/view/` | REL-405 | none |
| B4 | `objects` | `default` | `/objects/` | REL-401 | none |
| B5 Release 5 Orders and Delivery | `lookup` | `default`, `sent`, `code` | `/orders/lookup/` | REL-105 | `POST /v1/orders/lookup` |
| B5 | `orders` | `default`, `empty` | `/orders/` | REL-504 | `GET /v1/orders` |
| B5 | `order` | `hold`, `production`, `shipped`, `delivered`, `attention`, `reprint`, `cancelled`, `refundpending`, `refunded`, `refundfailed` | `/orders/view/` | REL-504, REL-406, REL-410, REL-506a | `GET /v1/orders/:id` |
| B5 | `cancel` | `confirm`, `refused` | `/orders/view/` | REL-406 | `POST /v1/orders/:id/cancel` |
| B5 | `problem` | `default`, `sent` | `/support/` | REL-504, REL-507 | none |
| B5 | `certificate` | `default`, `found`, `notfound`, `notissued` | `/verify/` | REL-508 | none |
| B6 Release 6 Operations | `queue` | `default`, `empty` | `/admin/orders/` | REL-509 | `GET /v1/admin/orders` |
| B6 | `order` | `default` | `/admin/orders/view/` | REL-509 | none |
| B6 | `action` | `refund`, `cancel`, `reprint`, `resend`, `forbidden` | `/admin/orders/view/` | REL-509 | `POST /v1/admin/orders/:id/actions` |
| B6 | `audit` | `default` | `/admin/audit/` | REL-509 | none |
| B6 | `queues` | `default` | `/admin/orders/` | REL-407b, REL-410 | none |
| B6 | `denied` | `default` | `/admin/` | REL-509 | none |

Issues with no board of their own (REL-001 to REL-005, REL-101, REL-110, REL-301, REL-400,
REL-407a, REL-502a, REL-510a/b, REL-604a/b, REL-605, REL-607a, REL-608a/b, REL-609) are in
`SPEC.md` and `ISSUES.md`. REL-202 (copy) and REL-602 (accessibility) apply to every board.
