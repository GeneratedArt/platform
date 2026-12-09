# Verification log (REL-004a, #25)

Dated notes for the technical re-verification. The register itself is
[`claims-register.json`](claims-register.json) (schema in `schemas/`), checked by
`node scripts/check_claims.mjs`. Provider rows (PRV-*) point at the REL-201 (#28)
provider matrix, `docs/release/provider-matrix.json`, which owns their grades.

## 2026-12-09 · session 07

**Access.** Every vendor documentation and sandbox host was refused by this
environment's network proxy (`docs.stripe.com`, `www.prodigi.com`,
`api.sandbox.prodigi.com`, `developers.google.com`, `developers.cloudflare.com`,
`support.gelato.com`, `dashboard.gelato.com`: no connection). No claim could be
re-graded to A. No sandbox account or key exists yet (REL-004b #26, stages 0.4 and 0.5).

**What was done.**
- Registered 49 claims: SUP-1…10, PAY-1…13, PRV-1…8, CF-1…4 and LEG-1…14 (legal and
  platform-terms claims, for counsel disposition in REL-004c #27). Every row is at its
  starting grade with a named fallback and the issues whose acceptance it holds open.
- Added the sandbox probes (`workers/api/scripts/probe_payment_sandbox.mjs`,
  `probe_supplier_sandbox.mjs`). Both refuse non-sandbox credentials or hosts and write
  redacted transcripts to `docs/release/transcripts/`. The supplier probe takes its paths
  from a config file and refuses to run until `reference_read_on` is set, because the
  research paths are grade B.

**Supplier API version (D7).** *Not chosen.* SUP-1 to SUP-3 remain grade B/C. The D7
rule cannot be evaluated until the Prodigi reference is read and the supplier probe has
run. Until then REL-502a (#55) builds against the mock and an adapter whose field mapping
is marked unverified; REL-502b (#62) cannot start its sandbox acceptance.

**PAY-8 and the G3a wording.** No first-party source was read, so the plan's fallback
applies: *the payment step of G3a is a recorded manual run per release, with automation
up to the redirect and from the signed webhook onward.* This changes to "automated in
the sandbox" only if PAY-8 is re-graded to A with a source that permits it.

**SUP-4 / SUP-5.** Not confirmed. REL-401 (#36) and REL-307 (#53) are blocked on them for
production rows; staging and CI use synthetic SKUs (`SYN-GICLEE-30X40-*`).

## Next runnable step

1. Owner approves the doc hosts for this environment (REL-004b stage 0.1). Hosts per
   claim are in each row's `hosts_to_allow`.
2. Read the payment and supplier references; for each claim set `new_grade`,
   `source_url`, `quote_or_field`, `read_on`, `reader`; record the supplier API version
   and the D7 result here in one sentence.
3. With sandbox keys in a local `.dev.vars` (never committed):
   `STRIPE_SECRET_KEY=… STRIPE_API_VERSION=… node workers/api/scripts/probe_payment_sandbox.mjs`
   and `SUPPLIER_API_KEY=… SUPPLIER_PROBE_CONFIG=… node workers/api/scripts/probe_supplier_sandbox.mjs`.
