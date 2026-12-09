// Versioned consent texts (REL-302 #44).
//
// DRAFT TEXTS. Wording is from the design handoff (B1 keep, B2 consent and
// receipt) and is subject to counsel review in REL-004c (#27). Provider
// names stay "named here at launch" until REL-004b (#26) signs them.
//
// A change of wording is a NEW policy version, never an edit of a stored
// row. Add the new version to POLICY_VERSIONS and set `requires_reconsent`
// on the old one when counsel says the change needs fresh consent;
// requireConsent() then answers 403 for events under the old version.
//
// text_hash = SHA-256 hex of the canonical JSON of exactly what
// GET /v1/consents/texts serves for that purpose (see canonicalText()).

export const PURPOSES = ["make_artwork", "keep_recipe", "print_and_send_to_printer"] as const;
export type Purpose = (typeof PURPOSES)[number];

export interface Recipient {
  role: string;
  name: string;
}

export interface ConsentText {
  purpose: Purpose;
  title: string;
  body: string;
  data_categories: string[];
  sensitive: boolean;
  recipients: Recipient[];
  storage: string;
  retention: string;
  withdraw: string;
}

export interface PolicyVersion {
  version: string;
  requires_reconsent: boolean;
  draft: boolean;
}

export const CURRENT_POLICY_VERSION = "2026-12-draft.1";
export const POLICY_VERSIONS: PolicyVersion[] = [
  { version: CURRENT_POLICY_VERSION, requires_reconsent: false, draft: true },
];

export const LOCALES = ["en"] as const;

const NAMED_AT_LAUNCH = "named here at launch";

export const AGE_STATEMENT = {
  text: "I confirm that I am 18 or older.",
  note: "Self-declared. We do not ask for a date of birth.",
};

export const TEXTS_EN: ConsentText[] = [
  {
    purpose: "make_artwork",
    title: "Make an artwork from one window",
    body:
      "I agree that GeneratedArt may read one window I choose, from my wearable account or from a file I import, and use it in this browser to make an artwork. Your browser reads the window directly; we do not store a token or the data.",
    data_categories: ["one window of wearable data, read in this browser"],
    sensitive: true,
    recipients: [{ role: "hosting", name: "Cloudflare" }],
    storage: "In this browser only. Nothing derived from the window is sent to us before you keep a piece.",
    retention: "The draft stays in this browser for up to 30 days, or until you clear this device.",
    withdraw: "Withdraw in one action under Account, Privacy. New imports and connections stop, and the draft on our side is deleted.",
  },
  {
    purpose: "keep_recipe",
    title: "Keep the recipe for this piece",
    body:
      "I agree that GeneratedArt stores the recipe for this piece so that it can be drawn again. Keeping stores a recipe: up to 600 unitless points that redraw this image. No times, no units, no device name. You can delete it at any time.",
    data_categories: ["artwork recipe: up to 600 unitless points", "style and engine version", "coverage and duration bands"],
    sensitive: true,
    recipients: [{ role: "hosting", name: "Cloudflare" }],
    storage: "Encrypted, in the European Union.",
    retention: "Until you delete the piece or your account. Backups are overwritten after 30 days.",
    withdraw: "Withdraw in one action under Account, Privacy. Every kept piece is deleted; a piece in an order in production is finished first.",
  },
  {
    purpose: "print_and_send_to_printer",
    title: "Print and send to the print partner",
    body:
      "I agree that GeneratedArt sends the image file of this piece, the print size, my name and my delivery address to its print partner so that the print can be made and delivered.",
    data_categories: ["image file", "print size", "name", "delivery address"],
    sensitive: false,
    recipients: [
      { role: "print partner", name: `Our print partner (${NAMED_AT_LAUNCH})` },
      { role: "payment provider", name: `Our payment provider (${NAMED_AT_LAUNCH}); receives no artwork data` },
      { role: "mail", name: `Our mail provider (${NAMED_AT_LAUNCH})` },
      { role: "hosting", name: "Cloudflare" },
    ],
    storage: "Order records in the European Union; the print partner keeps what it needs to make and deliver the print.",
    retention: "Until the order is delivered plus the reprint window; order and tax records for the period the law requires, without the artwork or anything it was made from.",
    withdraw: "Withdraw in one action under Account, Privacy. New proofs, quotes and orders stop; an order in production is finished.",
  },
];

export function textsFor(locale: string): ConsentText[] | null {
  return locale === "en" ? TEXTS_EN : null;
}

export function policyVersion(version: string): PolicyVersion | null {
  return POLICY_VERSIONS.find((p) => p.version === version) ?? null;
}

// Stable key order so the hash does not depend on object construction.
export function canonicalText(policy: string, t: ConsentText): string {
  return JSON.stringify({
    policy_version: policy,
    purpose: t.purpose,
    title: t.title,
    body: t.body,
    data_categories: t.data_categories,
    sensitive: t.sensitive,
    recipients: t.recipients.map((r) => ({ role: r.role, name: r.name })),
    storage: t.storage,
    retention: t.retention,
    withdraw: t.withdraw,
  });
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  let hex = "";
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export async function textHash(policy: string, t: ConsentText): Promise<string> {
  return sha256Hex(canonicalText(policy, t));
}

export async function ageHash(policy: string): Promise<string> {
  return sha256Hex(JSON.stringify({ policy_version: policy, age: AGE_STATEMENT.text, note: AGE_STATEMENT.note }));
}
