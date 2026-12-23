# Payment configuration (REL-403 #59)

No secret is written here or in `wrangler.toml`. The key is set with
`wrangler secret put STRIPE_SECRET_KEY --env <env>`. Staging gets a sandbox key, and production a live key once D8 is signed.

| Setting | Value | Status |
|---|---|---|
| Provider (D8) | `stripe` adapter, hosted page | **Not chosen**: D8 is unsigned (#26) |
| `STRIPE_API_VERSION` | pinned per environment (var) | **Not chosen**: needs the account (#25 PAY rows) |
| Webhook endpoint API version | same as above | **Not chosen**: set with #60 |
| `PAYMENT_METHOD_CONFIG_ID` | cards and wallets only | **Pending**: dashboard object made by the owner |
| Adaptive pricing | off per session (`adaptive_pricing[enabled]=false`) and off in the dashboard | per session: done; dashboard: owner |
| Automatic tax | on; tax only where registered (`docs/release/tax-registrations.md`) | registrations: none |
| Session expiry | `CHECKOUT_SESSION_TTL_MIN`, 30 to 1440, default 30 | done |
| Payable window | `ORDER_PAYABLE_HOURS`, default 24 | owner value (#26) |
| Timeout and retries | 10 s, 1 retry with the same idempotency key | done (`src/payments/stripe.ts`) |
| Return URL | `{SITE_ORIGIN}/checkout/return/?o={order_id}`; no session placeholder | done |

## Fail-closed rules
- `PAYMENT_PROVIDER` unset or unknown: 502 `payment_provider_unavailable` (the order is kept).
- `PAYMENT_PROVIDER=fake` with `ENVIRONMENT` or `SENTRY_ENVIRONMENT` = `production`: refused.
- The `stripe` adapter is refused in production while `MAPPING_VERIFIED` is false, and also with a key that is not a live key.
- CI runs `node workers/api/scripts/check_payment_config.mjs`. It fails the build on `PAYMENT_PROVIDER = "fake"`, `SUPPLIER = "mock"` or a key under `[env.production]`.
- `CHECKOUT_ENABLED` must be exactly `"1"`, and `SITE_ORIGIN` and `TERMS_VERSION` must be set. Otherwise create and resume return 503 `checkout_closed`.

## Unverified field mapping (REL-004a #25)
These need a sandbox read before `MAPPING_VERIFIED` can be set to true:
- **Decline signal:** `payment_intent.last_payment_error.code`, read with `expand[]=payment_intent`. Until it is confirmed, the return page falls back from `declined` to `abandoned`.
- **Collected shipping country:** `collected_information.shipping_details.address.country`, with a fallback to `shipping_details.address.country`.
- **Tax amount:** `total_details.amount_tax`.

## Webhook (REL-404 #60)
- **Endpoint:** `POST https://<api>/v1/webhooks/payments`. Create it at the provider with the same API version as above (not chosen yet).
- **Events:**
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
  - `charge.refunded` and `refund.*`, applied after a re-fetch (#61); stored as `deferred` while `REFUNDS_ENABLED=0` or while the payment is not known yet, and replayed by the sweeper
  - `charge.dispute.*`, applied after a re-fetch (#61); stored as `deferred` while `REFUNDS_ENABLED=0` or while the payment is not known yet, and replayed by the sweeper
- **Secrets:** `STRIPE_WEBHOOK_SECRET`, plus `STRIPE_WEBHOOK_SECRET_PREV` during rotation, set with `wrangler secret put … --env <env>`. If neither is set the endpoint answers 503, so the provider retries.
- **Verification:** HMAC-SHA256 over `t.raw_body`, with a 300 s tolerance and a constant-time compare. A body above 256 KB gets 413. An event whose mode differs from the environment gets 400 `mode_mismatch` and raises an alert.
- **Rollback:** disable the endpoint at the provider. Paid sessions are still claimed through `GET /v1/orders/:id?refresh=1`, and later through the #64 sweeper, because every path calls the same idempotent `fulfilCheckout`.
