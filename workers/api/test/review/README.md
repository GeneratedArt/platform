# Failing tests from the review of 23 December 2026

Each test here states the **correct** behaviour, so it fails until the problem is fixed. All data is synthetic, and the payment provider and supplier are fakes. CI does not run this folder: `npm test` reads only `workers/api/test/*.test.mjs`.

## Use them

1. Copy the folder you need into your own branch:
   ```
   git fetch origin claude/review-failing-tests-20261223
   git checkout origin/claude/review-failing-tests-20261223 -- workers/api/test/review/main
   ```
2. Run it: `cd workers/api && node --test test/review/main/*.test.mjs`
3. Once a problem is fixed, move the useful tests into `workers/api/test/` so that CI keeps them (and shorten the `../../` imports to `./`).

Run each folder only on the code it belongs to. On other code a test can fail for an unrelated reason. Tests named `control` pass before and after a fix. They show that the setup itself works.

| Folder | Belongs to | Checked at | Result there |
|---|---|---|---|
| `main/` | `main` | `35d3fbd6` | 41 fail, 7 controls pass |
| `pr337/` | #337 | `7926efaa` | 4 fail, 1 passes (evidence, see below) |
| `pr346/` | #346 | `eed31932` | 6 fail |
| `pr349/` | #349, which contains #348 | `6bf9c1c9` | 3 fail |
| `pr351/` | #351 | `bcd5a441` | 2 fail |
| `pr352/` | #352 | `859571b3` | 8 fail, 3 controls pass |
| `pr355/` | #355 | `5fe2b07e` | 2 fail |
| `tests/e2e/review/pr356/` | #356 | `d29ba1c3` | 2 fail (Chromium) |

`pr352/` compares with the Worker from before the cart. It unpacks commit `cdfdd3a6` into a temporary folder, so that commit must be in your clone.

## What each test proves

The full explanation and suggested fix are in the review comment on the issue or pull request named.

### Refunds and disputes: #61

| Severity | Problem | File in `main/` | Test name contains |
|---|---|---|---|
| High | A partial refund is paid twice after the operator also made it in the provider dashboard | `refund-paid-twice` | both tests |
| High | A refund the bank sends back is ignored | `orders-refunds-supplier`, `-more` | "the bank sends back", "after the bank return" |
| High | A buyer is told of a full refund but gets a part, and no queue shows it | `orders-refunds-supplier`, `-more` | "partial refund this database does not know", "paid back only a part" |
| Medium | A print is ordered although all the money was returned in the dashboard | `orders-refunds-supplier` | "partial refund still waiting" |
| Medium | The supplier cancels during a dispute that is then won: refunded, but shown in production for good | `orders-refunds-supplier` | "dispute that is then won" |
| Medium | `refund_requested` is answered for a refund that was stopped | `orders-refunds-supplier`, `-more` | "stops as unrecorded_provider_refund", "admin route" |
| Low | A cancel pending when a dispute is lost never closes | `orders-refunds-supplier` | "pending when a dispute is lost" |
| Low | A confirmed cancel with nothing left to refund is picked up for good | `orders-refunds-supplier`, `-more` | "nothing left to refund" |

### Supplier orders: #64

| Severity | Problem | File in `main/` | Test name contains |
|---|---|---|---|
| High | An order refunded in the dashboard is still printed when its create was not answered | `orders-refunds-supplier`, `-more` | "full refund from the dashboard" |
| Medium | A print is ordered while a dispute is open | `orders-refunds-supplier`, `-more` | "a dispute opens" |
| Low | After tokens are revoked, the supplier gets a file address that answers 404 | `orders-refunds-supplier` | "tokens revoked" |

### After a restore: #80

| Severity | Problem | File in `main/` | Test name contains |
|---|---|---|---|
| High | A cancel in the new hold refunds in full while the print goes out | `orders-refunds-supplier` | "cancels in the new hold" |
| Medium | A queued job whose Workflow instance errored is never restarted | `orders-refunds-supplier`, `-more` | "instance errored" |
| Low | The ledger match misses a refunded order whose print is live | `orders-refunds-supplier` | "ledger match reports" |

### Deletion: #77

| Severity | Problem | File in `main/` | Test name contains |
|---|---|---|---|
| High | After a lost dispute, a deleted buyer's name, address and print file are never erased | `deletion-live-orders`, `-more` | "lost dispute", "closes lost" |
| High | Deleting a piece destroys the only print file of a paid order that waits for an address | `deletion-live-orders`, `-more` | "waits for an address", "piece deleted, buyer answers" |
| Medium | A Keep saved during the account deletion blocks that deletion for good | `deletion-pieces`, `deletion-live-orders-more` | "Keep that lands", "slow upload" |
| Medium | A piece deleted while its Keep is uploading leaves its files in the bucket | `deletion-pieces`, `deletion-live-orders-more` | "between its row and its objects", "withdrawn while" |
| Medium | Disconnect with delete answers 500 when the provider is down for one piece | `deletion-live-orders`, `disconnect-delete` | "provider down", "provider is down" |
| Medium | A piece held back at disconnect is never deleted | `deletion-live-orders` | "just been paid" |
| Low | One account that cannot be removed holds back the ones after it | `deletion-live-orders`, `-more` | "does not hold back" |
| Low | A guest's withdrawn consent deletes a member's older pieces | `deletion-pieces` | "older pieces survive" |
| Low | Someone else's account deletion closes the owner's problem report | `deletion-live-orders` | "problem report stays open" |

### Request limits: #359, now on `main`

The fake applies Cloudflare's documented rule of one KV write per second to one key. Real Cloudflare was not used.

| Severity | Problem | File in `main/` |
|---|---|---|
| High | An operations page can answer 500 on a normal load, and always does while KV writes fail | `workbench-rate-limit` |
| Medium | Two requests from one address within a second can answer 500 on `/v1/catalog` and `/v1/explore` | `public-rate-limit` |

### Open pull requests

| PR | Severity | Problem | File |
|---|---|---|---|
| #352 | **Critical** | The print file of a deleted piece that is not the first print is never removed | `pr352/delete-one-piece` ("finished order") |
| #352 | High | A failed free reprint of one print refunds the whole order | `pr352/reprint-refund` |
| #352 | Medium | An order written by the old Worker after migration 0051 is never printed | `pr352/order-without-lines`, `-http` |
| #352 | Medium | Deleting such a piece leaves the payment page of an unpaid order open | `pr352/delete-one-piece` ("unpaid order") |
| #346 | Medium | A fully refunded order can hold a valid certificate (one of the two ways is on `main` too) | `pr346/certificate-refunded` |
| #346 | Medium | The late-parcel mail is dropped when only the reprint shipped | `pr346/reprint-notices`, `delivery-check-reprint` |
| #346 | Medium | Photos added before a report is sent again are lost (on `main` too) | `pr346/support-photos-retry` |
| #346 | Low | A closed reprint still says "We are printing this one again" | `pr346/reprint-notices` |
| #337 | Medium | A piece deleted during its render can leave files behind | `pr337/master-delete-race`, `master-delete-window` |
| #337 | Low | `PROOFS_ENABLED=0` does not stop the renderer | `pr337/proofs-off-switch` |
| #337 | Low | The library gives up after 3 minutes, before the 4-minute limit | `pr337/render-deadline`: evidence, **passes** while the problem exists |
| #356 | Medium | A capture that finishes late replaces the one in use | `tests/e2e/review/pr356/late-capture` |
| #348 | Low | One sample approval opens every region. **Only a fault if the owner says one sample does not cover all regions.** | `pr349/sample-and-shipping`, `sample-new-region` |
| #349 | Low | A size whose own rates are all off is sold at the general rate. A warning in `catalog_apply.mjs --check` may be the safer fix: a rate removed from the file is also stored as off. | `pr349/sample-and-shipping` |
| #351 | Low | The release check passes while the terms page still says draft, or a value is empty | `pr351/release-check-draft-terms` |
| #355 | Low | A failed read for the event answers 500 after the payment page opened; attempt 2 is never counted | `pr355/checkout-started` |

The browser test needs a built site: `SITE_DIR=<built _site> node --test e2e/review/pr356/late-capture.test.mjs` in `tests/`.
