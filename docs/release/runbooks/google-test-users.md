# Runbook: Google Health API test users (REL-212, #31)

While the OAuth app is in **Testing** status, only the accounts on its test-user list can authorise. The reported cap is 100 (grade B: search excerpts, not read first-party). That is what makes connect `invite_only` rather than `verified_live`.

Status: **not yet exercised.** No project exists (see `docs/release/provider-onboarding/google-health.md`, steps 3–5).

## Who may change the list
- OPS staff with the *OAuth Config Editor* role (or Owner) on the staging or production cloud project. That is two people at most, named in the ops roster, not here.
- Every change is logged as one line in the running count below: the date, `+1` or `-1`, the new total, and the initials of the operator. **Addresses never go in the repository, issues or chat.** They live only in the provider console.

## How a visitor asks to join
1. On `/make/` the connect card says "Invite-only preview" (B1 entry). The B2 `invite` notice says "Connecting a wearable is invite-only for now." It offers *Import a file instead*, and a request route only once one is decided. Until then there is no self-serve request, and invitations are by staff only.
2. Invitees are staff and consenting test participants recruited by the owner. Each has read the consent text from REL-302 (#44).
3. The operator adds the address in the console (OAuth consent screen → Test users → Add users), then logs `+1`.

## How a tester is removed
1. Console → OAuth consent screen → Test users → remove the address. Log `-1`.
2. Ask the person to revoke access at their Google Account's third-party access page, if they connected. REL-207 (#73) also revokes on disconnect.
3. Record once, from the dry run, whether the freed slot can be reused (question PRV-2 in REL-004a, #25).

## Dry run (acceptance)
- [ ] Add one new test account that holds no health data. Count goes to 1.
- [ ] Remove it. Count goes to 0.
- [ ] Record whether the slot was freed: _pending_.

## Running count

| Date | Change | Total | Operator |
|---|---|---|---|
| — | — | 0 | — |
