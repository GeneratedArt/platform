/**
 * What checkout, the order page and receipts say about tax: the sentence of the
 * terms of sale ("Price and tax"). To say that a price has tax in it needs a
 * registration in docs/release/tax-registrations.md;
 * scripts/check_commerce_data.mjs checks it.
 */
export const taxLine = (inside: "price" | "total") => `Any tax we are registered to collect is inside the ${inside}`;
