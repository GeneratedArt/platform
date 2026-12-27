# Counsel packet · REL-004c (#27) · release gate G2

**For:** counsel engaged by the owner. **Prepared:** 2026-12-09, session 07.
**Status:** not started; starts once the data stance (D3, D4, D11–D14) is signed in #26.
Engineering does not wait for this review; public release does. Nothing here is legal
advice: each item is a question with the product's current default and where the answer
lands. Dispositions are recorded per claim in
[`../claims-register.json`](../claims-register.json) (`counsel_disposition`:
`confirmed`, `corrected` or `not_applicable`) and approvals in `counsel-signoff.json`
(document, path, version, sha256, approved_by, approved_on, conditions).

## Questions, with the default the product is built on

| Claim | Question | Current default | Lands in |
|---|---|---|---|
| LEG-1 | Are the signals, unitless recipe and artwork health data needing explicit consent? Does the three-purpose consent suffice? | Assume yes; three unbundled purposes | #44, #37 |
| LEG-2 | Does Washington's MHMDA apply (separate policy, separate consents, backup deletion)? | Build the separate policy page | #37 |
| LEG-3 | FTC HBNR; breach timings | Runbook to 72 h | `breach-runbook.md` |
| LEG-4 | HMAC over the recipe as an internal number | Treated as personal data; never exposed | #45 |
| LEG-5 | Is 18+ self-declaration enough; wording | Draft wording | #44 |
| LEG-6 | Retention of order/tax records and consent events; disclosure of 30-day backups, 7-day logs | D12 defaults | #77, #37 |
| D12 | After a customer deletes an account or piece, may the print file, address and email be kept for 60 days after the order finishes, so that it can be reprinted? | 60 days (owner, 2026-12-23) | #77, #37 |
| LEG-7 | DPIA, processor agreements, representatives; payment provider as partial controller | Drafts to prepare | `dpia.md`, `processors.md` |
| LEG-8 | Made-to-order prints: change-of-mind returns, damage and refund terms per launch country | Damage/defect remedies only, marked draft | #56, #85 |
| LEG-9 | NV / CT / CA obligations beyond MHMDA + GDPR | Strictest baseline | #37 |
| LEG-10 | Server-side conversion events without identifiers: consent needed? | No consent; 14-event allow-list | #41 |
| LEG-11 | Google Health terms: paid print, sending image to printer, staff viewing artwork, keeping pieces after revoke, browser-held token | Invite-only; import-only fallback | #31, #71 |
| LEG-12 | Must derived data be deleted on provider revoke? | User chooses; per-provider override | #73 |
| LEG-13 | Naming Apple's Health app | "an export from the Health app", no badge | #37 |
| LEG-14 | Supplier DPA: processor role, 45-day artwork deletion, minimum personal data | Send file, spec, name, address, reference only | #62 |
| SUP-8 | Customer reprint window vs supplier's 14/30 days | Shorter (14 days); the owner has not chosen yet | #56, #67 |
| PAY-6 | Tax shown before payment? Behaviour outside registrations; duties | "Any tax we are registered to collect is inside the total"; duties buyer's responsibility | #56, #57 |
| D13 | Deleting or withdrawing during a live order | Before production cancel + refund; in production finish, then delete the print file after the reprint window; the recipe goes at once (owner, 2026-12-23) | #66, #77, #47 |

## Documents to approve (hashes recorded at approval)

Privacy policy (`/privacy/`), consumer health data policy (#37), each consent text and
the 18+ wording (#44), the consent receipt template, sale terms, returns and damage
policy, shipping and duties page (#56; draft surfaces carry a visible "Draft, not
approved" banner until then).

## Outputs requested

`review-memo.md`, `dpia.md`, `processors.md` (agreement status for each recipient named
on the receipt), `breach-runbook.md`, and a signed `counsel-signoff.json` row per document.
Any change counsel requires is filed as an amendment against #37, #44, #77, #56 or #73;
G2 stays open while one is open.

## External, not engineering

Engaging counsel, choosing jurisdictions to cover (entity's home plus each shippable
country group from D8), and signing. Engineering will not mark any row confirmed.
