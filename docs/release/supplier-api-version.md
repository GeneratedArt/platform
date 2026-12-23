# Supplier API version record · REL-502a (#55)

This record gates REL-502b (#62). Every value carries its evidence grade
(A first-party read or sandbox transcript; B search excerpt; C recall). Claim
ids refer to [`claims-register.json`](claims-register.json).

**Status: provisional, unverified.** No first-party page has been read and no
sandbox call made (vendor hosts are refused from the build environment; no
sandbox account yet). The adapter is refused in production until this record
is grade A and `MAPPING_VERIFIED` is set in `workers/api/src/suppliers/prodigi.ts`.

| Field | Value | Grade | Claim |
|---|---|---|---|
| Supplier | Prodigi (D7, provisional; runner-up Gelato) | B | SUP-1, SUP-10 |
| API version | v4.0 | B | SUP-1 |
| Base URLs | sandbox `https://api.sandbox.prodigi.com`, live unconfirmed | B | SUP-1 |
| Auth header | `X-API-Key` | B | SUP-1 |
| Idempotency or lookup-by-reference | Unknown: `idempotencyKey` body field (C) or `merchantReference` lookup (B). REL-502b looks up by reference before every create either way | C | SUP-2 |
| Callbacks | Per-order callback URL in v4 (B); signing unknown (C). Treated as a poke followed by a re-fetch | C | SUP-3 |
| Sandbox advances orders / fires shipment callbacks | Unknown | C | SUP-6 |
| SKU for D6, per region, and size label | Not confirmed; staging uses `SYN-GICLEE-30X40-EU`, `-UK`, `SYN-GICLEE-12X16-US` | B | SUP-4 |
| Bleed, sizing, formats, colour profile | Automatic bleed and fill sizing reported; sRGB advice is third-party only | B | SUP-5 |
| Quote shape | One quote per shipping method; `costSummary` items/shipping/tax; Budget untracked | B | SUP-7 |
| Rate limit | Unknown; adapter does not retry on 429 | C | SUP-9 |
| Retry of a create | None by the adapter: after a lost answer the order is looked up by reference first | n/a | SUP-2 |
| Refusal body | Class (address, asset, sku, other) read from the 4xx body; field names unverified | C | SUP-1 |

## Version equality

`SUPPLIER_API_VERSION` (when set in `workers/api/wrangler.toml`), the adapter
constant `PRODIGI_API_VERSION` and the version above must be equal;
`workers/api/test/supplier.client.test.mjs` checks this line:

api_version: v4.0
