# Artist Systems and Editions: designs

Designs for one sale seen from both sides. A runner turns a race into one unframed print. The artist
whose system drew it can see why the sale paid what it did. The studio checks both.

These are design references with simulated states. They are not production code. They do not say
that a feature exists.

## What is here

| Path | What it is |
|---|---|
| `pages/` | The design pages (`.dc.html`). `support.js` is the prototype runtime of the design tool. Never port it into the site |
| `screens/` | Pictures of the pages, for reading without the design tool |
| `HANDOFF.md` | One row per screen: boards, route, component, kind of work, open data, events, role, test. Then the exit tests |
| `DECISIONS.md` | Decided by the owner, assumed by the designers, open, later |
| `ISSUES.md` | 28 issues for the build, in order, with what each one waits for. They are filed after this folder is merged |
| `AUDIT-CHECK.md` | A page-by-page audit of the site, checked against the code on `main` |

The earlier designs and the plan for the first release are in `docs/design/release-journey/`.

## Where to start

| You want to see | Open in `pages/` |
|---|---|
| Everything on one page | `RouteMap-1440` |
| The buyer's path | `Main`, then `Model-1440` |
| The artist's path | `ArtistHome-1440`, then `Studio-1440` |
| The money | `Order-1440`, then `Earnings-1440` |
| The studio's side | `OpsQueue-1440`, then `Reconcile-1440` |
| The parts | the boards that start with `Library-` |

File names: `-1440` is desktop, `-390` is phone, `-States` holds loading, empty, error and other
states. `-320`, `-768` and `-LargeText` exist for the densest screens only. `Gift`, `Products` and
`Collab` are sketches for later. A `2` or `3` in a library name means the next part of the same board.

## How to view

- **Pictures.** Open the files in `screens/`. This works on GitHub.
- **Pages.** Serve the folder and open a page in a browser, for example
  `python3 -m http.server` inside `pages/`, then `http://localhost:8000/RouteMap-1440.dc.html`.
  Links work, and so do the buttons on the screens. What they change is simulated in the page.
  Some buttons are only drawn: those on the sketches (`Gift`, `Collab`), on the `-States` boards and
  on most `Library-` boards. The fonts are loaded from the web. If an artwork picture is missing in a page, use
  `screens/`.

## What is fictional

Release days and order days are two separate counts: day 1 of order O42 is the day it was paid.

Everything in the story: Mira Vale, Tomas Reyes, After the Bend, piece P17, order O42, all other
orders and cases, prices, rates, shares, dates, limits, addresses and certificates. No real person's
data was used. Example numbers are made up and are labelled "Example". They are not measurements.

No price, delivery time, artist rate or payout date on a board is a promise.

## What was checked

- The boards were drawn in one desktop browser engine at 1440 and 390 px, and the phone boards also
  at 320 px, and were looked at. Four screens were also drawn at 768 px, and three phone screens with
  text at 200%. The scripts looked for sideways scroll, small controls and script errors. A script also
  doubled the text on every phone board: none of the 390 px boards scrolls sideways.
- A script went through the walkthroughs with the keyboard alone, at 1440 and 390 px. In the order
  scenario, five steps of the product brief are shown in another way. `HANDOFF.md` lists them under
  "The walkthrough".
- Every code path in `HANDOFF.md` and `AUDIT-CHECK.md` was checked on `main` at `3aa146f3`, 27 December.
- A reviewer who had not worked on the boards checked ease of use, truth and consistency at the end. What changed
  after that is listed in `DECISIONS.md`, rows 21 to 31 of "Changes on approved boards".
- Then eight helpers read all 120 boards and the papers against the code, and pressed through the paths. Three of the
  eight only tried to disprove what the others found. 40 different points held. Rows 32 to 43 list the repairs.

That is a check of a drawing. It is not a test of a product.

## What is still open

None of this has been done. Nothing goes on sale before it has.

| Open | Why it matters |
|---|---|
| **OPEN**: people who use screen readers and keyboards every day try the journeys | The boards name the order, the focus and what is read out. Nobody has confirmed that it works for them |
| **OPEN**: small real phones, iOS and Android, touch, large text set on the phone itself, a weak network | Only a desktop browser was used, at phone widths |
| **OPEN**: other browsers | One engine was used |
| **OPEN**: a first-time buyer and an artist try the walkthrough without help | The wording has not been tested with anyone |
| **OPEN**: staging with a payment sandbox and a print sandbox | No payment, print job or refund was made |
| **OPEN**: a printed specimen, inspected by a person | Trim, colour, paper and packaging are assumptions until then |
| **OPEN**: a rehearsal in which one order, one partial refund and one payout match to the cent | The arithmetic is only drawn |
| **OPEN**: artist terms, sale terms, tax, retention and edition terms | See `DECISIONS.md` |

## Rules for changing this folder

- Made-up data only. No name, email or address of a real person.
- No price or rate without the word "illustrative".
- A new screen needs a row in `HANDOFF.md` and a place on the route map.
- If the code moves on, check `AUDIT-CHECK.md` again and change its date.
