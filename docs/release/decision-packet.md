# Decision packet · REL-004b (#26) · release gate G1

**For:** the owner. **Prepared:** 2026-12-09, session 07. **Updated:** 2026-12-23, S01. **Status:** four answers given on 2026-12-23 (below); nothing signed.
This packet lists what must be chosen, the recommended default, and which tickets change
if the choice differs. It is not the record: signatures go into `docs/release/decisions.json`
(append-only, schema and check script per #26), signed by the owner. Account creation
(payment and supplier sandboxes) is also the owner's. Claim ids (SUP-, PAY-, PRV-, CF-,
LEG-) refer to [`claims-register.json`](claims-register.json); none is re-graded yet.

**Start here.** Three answers unblock the most work: I1 and I2 below (they open staging and a safe
first production deploy), and S2 (the payment and supplier sandbox accounts).

## Answered by the owner, not yet signed

Given on 2026-12-23. Engineering builds on these. The signature in `decisions.json` and
counsel's review (#27) are still needed, so G1 and G2 stay open.

| # | Answer | Still open |
|---|---|---|
| D13 | As drafted. Before production: cancel and refund. In production: finish the order, then delete the print file after the reprint window. The recipe goes at once | — |
| D12, reprint window only | `REPRINT_WINDOW_DAYS` = 60. After an account or piece is deleted, the print file, address and email are kept this long after the order finishes | The other periods in D12, and how long a customer may ask for a reprint (section 3) |
| Mail provider | Cloudflare Email Sending as primary, beta status accepted | Sending subdomain, From and reply-to addresses, fallback provider, how long an address stays suppressed |
| Order lookup (#78) | The fourth lookup of the same order within an hour still answers 202 and sends no mail. This replaces the 429 in the issue, which would show that the order exists | — |

## 0 · Infrastructure and operations

Commands for each item are in the linked document. Nobody runs them before the item is signed.

| # | Choose | Recommended | Why | Blocks if unsigned |
|---|---|---|---|---|
| I1 | Production maker database: create a new one, or convert the old one in place | A new, empty `generatedart-maker`; keep the old one as the way back | The old database was built from other migrations, and this repository's migrations fail on it. It holds fewer than ten rows ([runbook](runbooks/d1-migrations.md)) | #22, #23, every API deploy to production |
| I2 | Create staging: Worker, databases, KV, EU buckets, DNS, Access | Create it as written in [`environments.md`](environments.md) | None of it exists. Gates G3 to G7 can only be proven there | #23, #69, #80, #81, #82 |
| I3 | A read-only Cloudflare token for the state check | Issue one, production only | Routes, DNS, Access, cron and secret names are still unverified | #22 |
| I4 | Nightly backup: EU bucket with 30-day expiry, export token, lock on `masters/ordered/` | As in [`restore-runbook.md`](restore-runbook.md); lock length follows D12 | No backup runs today | #80 (G6) |
| I5 | Who may run a production restore | One named person plus one approver | The replay tool refuses production until this is set | #80 |
| I6 | Alert channel, on-call person, and who may mute | One staging and one production channel; one named person | Alerts have nowhere to go | #81 (G7) |
| I7 | Maker admins, by user id, behind an Access application for `/v1/internal/*` | One or two people | The routes stay closed until both are set | #97 |
| I8 | How long a vacated maker handle stays reserved | 90 days | Stops someone taking over a known name | #97 |
| I9 | When the site's content policy starts blocking | After two weeks of reports on production with nothing legitimate in them | It only reports today; blocking too early can break pages | #98 |
| I10 | Disable GitHub Pages | Yes, once it is confirmed that it serves no domain | It still builds every push | #100 |
| I11 | Protect `main`: pull request and green checks required, no force-push | Yes, with the Worker API and site checks required | `main` has no protection or ruleset today, and every push deploys the site | #24 |
| I12 | May the mail log keep the recipient address of a receipt, and for how long | Same period as D12 | The leak scan needs a yes or no for this field | #82 |

## 1 · Needed first (they unblock staging work)

| # | Choose | Default | Why now | Blocks if unsigned | Claims |
|---|---|---|---|---|---|
| E1 | Legal entity and payment-account country | — (no default) | The sandbox account needs it; treat the country as fixed (PAY-12) | #59, #60, #61, #66, #69 | PAY-11, PAY-12 |
| E2 | Launch currency (ISO 4217) | — | Every catalogue amount and quote is in it | #36 production rows, #57 | — |
| E3 | Shippable countries (ISO alpha-2) and regions | — | Catalogue `shippable_countries`, quote validation | #36, #56, #57 | SUP-4, PAY-6 |
| D6 | First SKU | Unframed giclée 30 × 40 cm (12 × 16 in) | Master size, proof aspect, catalogue row | #36, #53, #54, #83 | SUP-4, SUP-5 |
| D7 | Supplier | Prodigi, provisional; runner-up Gelato; tracked shipping only | Rule cannot be evaluated until docs are read (SUP-1) | #55, #62 | SUP-1…10 |
| D8 | Payment surface | Hosted checkout page, cards and wallets, tax-inclusive, address taken before the quote, conversion off | Shapes #57–#60 | #59, #60 | PAY-3…7 |
| D16 | Hold before production | One value in 30–60 min | Cancel window, delivery window, first workflow step | #63, #66, #57 | SUP-8 |
| S1 | Approve vendor doc hosts for the session environment | Allow (hosts listed per claim in `hosts_to_allow`) | Only way to re-grade SUP/PAY rows | #25 → #55, #62 | all |
| S2 | Open payment sandbox (one per environment) and supplier sandbox | Open | Probes and sandbox suites | #25, #55, #59, #69 | PAY-9, SUP-6 |

## 2 · Data stance (counsel reviews after signing, #27)

| # | Default | If changed, rework in | Claims |
|---|---|---|---|
| D1 First provider | Google Health API, 3 read-only scopes, invite-only until verified | #31, #71, #37, #44 | PRV-1…3, LEG-11 |
| D2 Apple Health | Local import of the user's own export | #75 → P0, #92 | PRV-8 |
| D3 Raw data travel | Never reaches our server; one-shot grant | #70, #71, #37, #44, #40 | LEG-11 |
| D4 What is stored | Recipe (≤600 unitless points), HMAC number at Keep | #45, #46, #52, #40 | LEG-4 |
| D5 Identity | Guest → email code → optional passkey; maker `users` untouched | #32, #88 | — |
| D9 Order engine | D1 state machine, one Workflow per order, 5-min sweeper, daily ledger | #58, #60, #63, #64 | PAY-1 |
| D10 Print master | Deferred to the REL-005 spike (#29) | #53, #35 | CF-2 |
| D11 Storage | New EU consumer D1 + private R2 | #23 (must precede creation) | — |
| D12 Retention | Draft 30 d; logs 7 d; backups 30 d; reprint window 60 d (answered) | #77, #80, #44, #37 | LEG-6, SUP-8 |
| D13 Delete during an order (answered) | Before production cancel + refund; in production finish then delete | #66, #77, #47, #52 | SUP-8 |
| D14 Location | No route geometry | #71, #34 | — |
| D15 Voice | Hidden | #48 | — |

## 3 · No engineering default (must be filled, or deferred with the gate that needs it)

| Item | Needed by | Affects |
|---|---|---|
| Tax registrations and duties stance | Live sales (not staging) | #56, #57, #27 (PAY-6) |
| Refund and damage policy | G2 | #56, #61, #85 |
| Reprint window offered to customers (supplier says 14 or 30 days) | G2 | #56, #67, #77 (SUP-8) |
| 18+ wording (final text via counsel) | G2 | #44 (LEG-5) |
| Sending domain and support mailbox | Before receipt mail | #33, #65, #85 |
| Statement descriptor | Live activation | #59 |
| Customer email/phone passed to supplier? (default: no) | #62 | #62 (LEG-14) |
| Operations and support role holders | #76 | #76 |
| Beta mail provider acceptable? Answered: yes, Cloudflare Email Sending | #33 | #33 (CF-1) |
| Release choice: import + invite-only connect, or wait for verification | Public release | #87 (PRV-3) |
| Budget and timing for Google verification and assessment | #31 | #31, #87 |
| Consent to one live staff run | G3b | #74 |
| Staging hostnames | #23 | #23 |

## 4 · Physical sample (G8, #83)

Real purchase; owner-initiated only. Engineering prepares the checklist in
[`sample-checklist.md`](sample-checklist.md) once a synthetic master exists (#53).

## 5 · Gates

| Gate | What proves it | State on 2026-12-23 |
|---|---|---|
| G1 | D1 to D16 signed | Open: none signed; D13 and part of D12 answered |
| G2 | Counsel sign-off | Open: the [counsel packet](legal/counsel-packet.md) is ready, not reviewed |
| G3a | Slice A accepted in staging | Open: passes in CI with fakes; no staging |
| G3b | Slice B on the mock provider, plus one recorded live run | Open: mock runs pass in CI; no live run |
| G4 | Keyboard, reduced motion, 390 and 320 px; one iPhone and one Android by hand | Open: the browser part is automated; no device run is recorded |
| G5 | Leak scan | Open: CI part only |
| G6 | Restore drill | Open: rehearsed locally only |
| G7 | Alerts proven in staging | Open: rehearsed locally only |
| G8 | Physical sample approved | Open: owner purchase |
| G9a | Live provider run recorded | Open |
| G9b | Provider verification approved | Open |

## How to sign

Add one row per decision to `docs/release/decisions.json` with `status` `signed`, `changed`
or `deferred`, `signed_by`, `signed_on`, `affects` (issue numbers) and `supersedes` when
replacing an earlier row. A changed row must list affected issues; engineering then files
board and spec amendments against them.
