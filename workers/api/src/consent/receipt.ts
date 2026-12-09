// Consent receipt (REL-302 #44). Built only from an event and the text it
// was given under; a fixed key allow-list (RECEIPT_KEYS) is enforced by
// test. No measured value, window time, device name, piece id, kept or
// preview number, email address or IP address can appear: none of those
// is an input to this function.
import type { ConsentEventRow } from "../db/consents";
import { AGE_STATEMENT, type ConsentText } from "./texts";

export const RECEIPT_SCHEMA_VERSION = 1;
export const RECEIPT_KEYS = [
  "receipt_id", "schema_version", "issued_at", "language", "principal_id", "controller", "notice", "purpose",
  "basis", "data_categories", "sensitive", "collection_method", "recipients", "storage_location", "retention",
  "withdrawal", "event", "age_declaration",
] as const;

export interface ReceiptContext {
  siteOrigin: string; // e.g. https://generatedart.com
  issuedAt: number;
}

export function buildReceipt(given: ConsentEventRow, withdrawn: ConsentEventRow | null, text: ConsentText, ctx: ReceiptContext) {
  return {
    receipt_id: given.id,
    schema_version: RECEIPT_SCHEMA_VERSION,
    issued_at: new Date(ctx.issuedAt * 1000).toISOString(),
    language: given.locale,
    principal_id: given.principal_id,
    controller: "GeneratedArt (legal entity named here at launch)",
    notice: { policy_version: given.policy_version, url: `${ctx.siteOrigin}/privacy/`, text_hash: given.text_hash },
    purpose: { id: given.purpose, title: text.title, text: text.body },
    basis: "explicit consent",
    data_categories: text.data_categories,
    sensitive: text.sensitive,
    collection_method: "checkbox on generatedart.com, unticked by default",
    recipients: JSON.parse(given.recipients_json) as { role: string; name: string }[],
    storage_location: text.storage,
    retention: JSON.parse(given.retention_json) as string,
    withdrawal: { method: "one action under Account, Privacy", url: `${ctx.siteOrigin}/account/privacy/` },
    event: {
      state: withdrawn ? "withdrawn" : "given",
      given_at: new Date(given.created_at * 1000).toISOString(),
      withdrawn_at: withdrawn ? new Date(withdrawn.created_at * 1000).toISOString() : null,
    },
    age_declaration: { declared_18_or_older: given.age_declared_18 === 1, statement: AGE_STATEMENT.text, note: AGE_STATEMENT.note },
  };
}

export type Receipt = ReturnType<typeof buildReceipt>;

export function receiptText(r: Receipt): string {
  const lines = [
    "GeneratedArt consent receipt",
    "",
    `Receipt id: ${r.receipt_id}`,
    `Issued: ${r.issued_at}`,
    `Controller: ${r.controller}`,
    `Purpose: ${r.purpose.title} (${r.purpose.id})`,
    `You agreed to: ${r.purpose.text}`,
    `State: ${r.event.state}; given ${r.event.given_at}${r.event.withdrawn_at ? `; withdrawn ${r.event.withdrawn_at}` : ""}`,
    `Basis: ${r.basis}`,
    `Data: ${r.data_categories.join("; ")}`,
    `Sensitive: ${r.sensitive ? "yes" : "no"}`,
    `Recipients: ${r.recipients.map((x) => `${x.role}: ${x.name}`).join("; ")}`,
    `Stored: ${r.storage_location}`,
    `Kept for: ${r.retention}`,
    `Withdraw: ${r.withdrawal.method} (${r.withdrawal.url})`,
    `Age: ${r.age_declaration.statement} ${r.age_declaration.note}`,
    `Notice: policy ${r.notice.policy_version}, text hash ${r.notice.text_hash}, ${r.notice.url}`,
    `Principal: ${r.principal_id}`,
    "",
    "This receipt holds no measured value: no heart rate, no times from your window and no device name.",
  ];
  return lines.join("\n") + "\n";
}
