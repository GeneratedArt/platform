// REL-305 (#46): every proof, quote, order and paid-claim handler must
// call assertOrderable (src/consumer/pieces/guard.ts) so a sample piece can
// never be printed or charged. This test fails when such a handler file
// exists without importing the guard. REL-308 #54, REL-402 #57, REL-403 #59
// and REL-404 #60 each also test the refusal at their own route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { apiDir } from "./helpers/d1.mjs";

const SRC = join(apiDir, "src");
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
// handler files under a proofs/quotes/orders/checkout/payments directory, or named after one
const GUARDED = /(^|\/)(proofs?|quotes?|orders?|checkout|payments?)(\/[^/]*)?handlers?\.ts$|(^|\/)(proofs?|quotes?|orders?|checkout|payments?)\/[^/]*webhooks?[^/]*\.ts$/;

// The sample refusal each file may rely on. assertOrderable is the shared
// guard; S07's commerce code (#57, #59, #60) refuses samples through its own
// reads, each with a route test: the quote read (loadProofForQuote, 409
// sample_not_printable), the order read (loadOrderable, 409) and the paid
// claim's SQL guard (CLAIM_GUARD in orders/claim.ts, used via fulfilCheckout).
const SAMPLE_GUARDS = [/\bassertOrderable\b/, /\bloadProofForQuote\b/, /\bloadOrderable\b/, /\bfulfilCheckout\b/];
// Signature checking only: it never reads a piece, a proof or an order.
const NOT_A_HANDLER = new Set(["payments/webhook.ts"]);

test("proof, quote, order and payment handlers refuse samples through a named guard", () => {
  const files = walk(SRC).map((f) => relative(SRC, f).split("\\").join("/")).filter((f) => GUARDED.test(f) && !NOT_A_HANDLER.has(f));
  const missing = files.filter((f) => { const src = readFileSync(join(SRC, f), "utf8"); return !SAMPLE_GUARDS.some((g) => g.test(src)); });
  assert.deepEqual(missing, [], "these handler files refuse samples through no named guard");
  assert.ok(/pc\.is_sample = 1/.test(readFileSync(join(SRC, "orders/claim.ts"), "utf8")), "the paid claim keeps its sample guard");
});

test("the pattern matches the paths later issues will use", () => {
  for (const p of ["consumer/proofs/handlers.ts", "quotes/handlers.ts", "orders/handlers.ts", "checkout/handlers.ts", "payments/webhooks.ts", "consumer/orders/handlers.ts"]) assert.ok(GUARDED.test(p), p);
  for (const p of ["consumer/pieces/handlers.ts", "catalog/handlers.ts", "consent/handlers.ts"]) assert.ok(!GUARDED.test(p), p);
});
