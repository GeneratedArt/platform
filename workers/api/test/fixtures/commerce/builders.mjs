// Synthetic commerce fixtures (REL-402 #57; reused by #58-#68).
// Every value is synthetic: fake account ids, the staging catalogue's
// SYN- SKUs, and addresses on reserved test streets. No real person.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { apiDir, D1Shim, applyMigrations } from "../../helpers/d1.mjs";
import { buildSql } from "../../../scripts/catalog_apply.mjs";

export const CATALOG = JSON.parse(readFileSync(join(apiDir, "catalog", "catalog.staging.json"), "utf8"));
delete CATALOG._comment;
export const VARIANT_ID = CATALOG.variants[0].id;

const PROOFS_SQL = readFileSync(join(apiDir, "test", "fixtures", "consumer", "proofs_pieces.sql"), "utf8");

export const ADDRESSES = {
  DE: { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" },
  GB: { name: "Test Buyer", line1: "1 Example Road", line2: "Flat 2", city: "London", region: "", postal_code: "SW1A 1AA", country: "GB" },
  US: { name: "Test Buyer", line1: "1 Example Ave", line2: "", city: "Springfield", region: "IL", postal_code: "62701", country: "US" },
  CH: { name: "Test Käufer", line1: "Beispielweg 3", line2: "", city: "Zürich", region: "", postal_code: "8001", country: "CH" },
};

// Consumer DB with the catalogue seeded and the proofs/pieces test tables.
export function commerceDb({ catalog = CATALOG, withProofs = true, at = 1_800_000_000 } = {}) {
  const db = applyMigrations(new D1Shim());
  db.raw.exec(buildSql(catalog, at).join("\n"));
  if (withProofs) db.raw.exec(PROOFS_SQL);
  return db;
}

const id = (p) => `${p}_${randomBytes(6).toString("hex")}`;

export function seedProof(db, accountId, { approved = true, sample = false, status = "kept", variantId = VARIANT_ID } = {}) {
  const piece = id("pc");
  const proof = id("pf");
  const t = Math.floor(Date.now() / 1000);
  db.raw.prepare("INSERT INTO pieces (id, account_id, status, is_sample, created_at) VALUES (?, ?, ?, ?, ?)").run(piece, accountId, status, sample ? 1 : 0, t);
  db.raw
    .prepare("INSERT INTO proofs (id, account_id, piece_id, variant_id, approved_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(proof, accountId, piece, variantId, approved ? t : null, t);
  return { pieceId: piece, proofId: proof };
}

// A stored quote row, priced from the staging catalogue (DE: 1234 + 111).
// `expired: true` gives one whose expiry is already past: the "expired quote"
// fixture. Use with `insertQuoteRow`.
export function quoteRow(accountId, proofId, { country = "DE", expired = false, state = "open", now = Math.floor(Date.now() / 1000), ...over } = {}) {
  const ship = ADDRESSES[country] ?? ADDRESSES.DE;
  return {
    id: "qt_" + randomBytes(16).toString("hex"),
    account_id: accountId,
    proof_id: proofId,
    piece_id: over.piece_id ?? "pc_fixture",
    variant_id: VARIANT_ID,
    region: "EU",
    supplier_sku: "SYN-GICLEE-30X40-EU",
    size_label: "30 × 40 cm",
    currency: "EUR",
    item_minor: 1234,
    shipping_minor: 111,
    shipping_method: "tracked",
    shipping_source: "table",
    tax_behavior: "inclusive",
    total_minor: 1345,
    delivery_days_min: 3,
    delivery_days_max: 6,
    supplier_quote_status: "ok",
    supplier_cost_json: JSON.stringify({ method: "Standard", items_minor: 500, shipping_minor: 300, currency: "EUR" }),
    ship_to_json: JSON.stringify(ship),
    country: ship.country,
    terms_version: "0.1.0-draft",
    state,
    idempotency_key: null,
    created_at: expired ? now - 3600 : now,
    expires_at: expired ? now - 60 : now + 1800,
    redeemed_at: null,
    redeemed_order_id: null,
    ...over,
  };
}

export function insertQuoteRow(db, row) {
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO quotes (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((k) => row[k]));
  return row;
}
