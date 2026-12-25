# Native companion: decision record

Tracking: REL-210 (#92). Checked by `scripts/check_native_companion.mjs`.

Decision: stay web
Decided by: OWNER
Date: 2026-12-23

Apple Health and Android Health Connect can be read only by an app on the phone. The question is
whether to build one, or to stay with the web and file import.

## Options

| | Option | What changes for a buyer |
|---|---|---|
| 1 | Stay web and import | Nothing. Apple users export a file from the Health app and pick it on `/make/`. Android users use the Google Health connection when it opens, or a file |
| 2 | Build an iOS reader | An iPhone app reads one window from HealthKit and hands the recipe to the web |
| 3 | Build an Android reader | The same, from Health Connect |
| 4 | Build both | Options 2 and 3, as two apps |

**OWNER chose option 1, until the reopening measure under Kill criteria is met.** The grade A
purpose rules below were the main reason in the proposal; the import counts do not exist yet.

## Evidence and grades

A = read on the publisher's own page. B = excerpt, or read in part. C = recalled or inferred.

| Fact | Grade | Source, date read |
|---|---|---|
| HealthKit is a framework on the device. It has no web or server interface | A | Provider matrix, Apple row |
| Apple's licence, 3.3.3(H): an app "must not access the HealthKit APIs … unless the use of such APIs is for health, motion, and/or fitness purposes", and that use must be "clearly evident in Your marketing text and user interface" | A | Apple Developer Program License Agreement, 2026-12-23 |
| The same section allows giving HealthKit information to a third party only with the user's consent, "and then only for purposes of enabling the third party to provide health, motion, fitness, and/or journaling services" | A | same |
| App Review 2.5.1: "HealthKit should be used for health and fitness purposes and integrate with the Health app" | A | App Review Guidelines, 2026-12-23 |
| Membership is 99 USD a year. An organisation needs a D-U-N-S number | A | developer.apple.com/programs/enroll, 2026-12-23 |
| Health Connect is on the device and Android only, with no OAuth or web interface | A | Provider matrix, Health Connect row |
| Google Play requires the Data safety section and the Health apps declaration for every release that uses Health Connect data, with a reason for each data type | A | developer.android.com, "declare access", 2026-12-23 |
| That form offers a fixed list of health features: activity, nutrition, period tracking, sleep, stress, medical features and research. None is art or prints | A | same |
| Which uses Google Play's Health Connect policy approves | B | Not read: support.google.com is not reachable from CI sessions |
| An art-first app may be refused by either store | C | **Inference.** Neither store says so in the pages read |
| Whether a picture made from a reading counts as "information obtained through" HealthKit, so that sending it to a printer breaks 3.3.3(H) | C | **Open question for COUNSEL** |
| How many people import a file, and how often it fails | none | Not measured: no production events exist |

## Data path

The same for options 2 to 4. D3 and D4 stay as they are.

1. The app asks for one signal and reads one window on the phone.
2. The app reduces it to the recipe on the phone: at most 600 points without units or times.
3. The app hands the recipe to the web flow with a one-time code.
4. The recipe is stored only at Keep, with consent. The raw series, times and device names never
   leave the phone.

Step 3 needs a new endpoint. It is a proposal for a later issue, not something this record approves.

## Cost and lead time

| | iOS reader | Android reader |
|---|---|---|
| Approval steps | Organisation enrolment, HealthKit entitlement, App Review | Play Console account, Data safety, Health apps declaration, review |
| Fees | 99 USD a year (A) | Play registration fee: not checked |
| Purpose to declare | Health or fitness, visible in marketing and in the app (A) | One or more features from the fixed list (A) |
| What leaves the phone | The recipe only | The recipe only |
| Store lead time | No page read states one | No page read states one |
| Build cost | No estimate: OWNER to obtain | No estimate: OWNER to obtain |
| Who maintains it | Unassigned | Unassigned |

Option 1 costs nothing new. Option 4 adds both columns.

## Review risk

- **iOS: high (inference).** The product is a print. The licence asks for a health or fitness
  purpose that is evident in the marketing and the app.
- **Android: high (inference).** The declaration has no feature that describes the product.
- **Not a way round it:** adding a small fitness feature only to pass review would misstate the
  app's purpose.
- **Option 1:** no store review. Whether a file the user exported is outside the HealthKit licence
  is itself an inference (grade C in the matrix).

## Decision

**Stay web and import**, decided by OWNER on 2026-12-23, in answer to a direct question that named
all four options. The Apple and Android rows of `docs/release/provider-matrix.json` carry the same
decision and date.

To change it, OWNER replaces the three lines at the top. Use one of: `stay web`, `build iOS`,
`build Android`, `build both`.

Before a decision to build, OWNER needs: a budget, a named builder and maintainer, and COUNSEL's
reading of 3.3.3(H) and the Play policy.

## Kill criteria

**What would reopen option 1.** The measure is the entry-path report in `docs/release/alerts.md`:
the share of `window_selected` events whose source class is `import`, over 30 days. OWNER set
the numbers on 2026-12-23. No production events existed then, so they are a starting judgement.

- Events needed before the share is read: 200
- Import share, in two reports in a row: above 60 %
- Or imports are more than 3 times the connections

Note, not part of the rule: while the Google connection is closed, nearly every real window is an
import, so a high share then says little about whether buyers want an app.

**What would stop a build (options 2 to 4).**

- COUNSEL reads 3.3.3(H) or the Play policy as excluding the product.
- Either store refuses the declared purpose and the refusal stands after one appeal.
- The app would have to send raw readings, times or device names off the phone.

## Follow-up issues

None: staying on the web needs no new work. If the decision is to build, open one issue per app with an
owner, and restate D3 and D4 in each as constraints.
