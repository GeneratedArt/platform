# Tax registrations · REL-408 (#56)

The record behind any "tax included" statement. No secrets. The registrations
are owner actions outside the repository (REL-004b #26, stage 2.1); this file
records them. While no row says **yes**, `scripts/check_commerce_data.mjs`
fails any buying page that says tax or VAT is included.

| Jurisdiction | Registered | Effective date | Registration held by | Who watches thresholds | Sandbox tax registration set |
|---|---|---|---|---|---|
| (none yet) | no | — | — | — | — |

Claims: PAY-6 (tax only where registered; duties not calculated) is grade B.
Sandbox check (manual, recorded here when done): a test checkout to a registered
country shows tax inside an unchanged total; to an unregistered listed country
the same total with zero tax.
