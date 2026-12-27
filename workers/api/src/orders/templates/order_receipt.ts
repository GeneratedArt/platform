// order_receipt mail (REL-405 #65), in the REL-110 (#33) TemplateDef shape
// so it registers in src/mail/templates/registry.ts with one line once #33
// lands. Closed params: order number, item name and size, amounts,
// address summary, cancel-until, status and terms links.
// No artwork, style, kept or preview number, piece id, signal wording,
// card details or certificate promise.

import { taxLine } from "../../../client/lib/tax";
import type { ReceiptMailParams } from "../mailer";

export const RECEIPT_PARAM_KEYS = [
  "order_number", "item_name", "size_label", "item_minor", "shipping_minor", "total_minor", "currency",
  "ship_name", "ship_city", "ship_postal_code", "ship_country", "cancel_until", "status_url", "terms_url",
] as const;

export function money(minor: number, currency: string): string {
  return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;
}
function utc(ts: number): string {
  return new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function validate(p: Record<string, unknown>): ReceiptMailParams {
  for (const k of Object.keys(p)) if (!(RECEIPT_PARAM_KEYS as readonly string[]).includes(k)) throw new Error(`unknown_param:${k}`);
  for (const k of ["item_minor", "shipping_minor", "total_minor"]) if (!Number.isInteger(p[k])) throw new Error(`bad_param:${k}`);
  for (const k of ["status_url", "terms_url"]) if (typeof p[k] !== "string" || !/^https:\/\//.test(p[k] as string)) throw new Error(`bad_param:${k}`);
  if (/[?&]t=/.test(p.status_url as string)) throw new Error("bad_param:status_url"); // token only in the fragment
  return p as unknown as ReceiptMailParams;
}

function render(p: ReceiptMailParams): { subject: string; text: string; html: string } {
  const rows: [string, string][] = [
    [`${p.item_name}, ${p.size_label}`, money(p.item_minor, p.currency)],
    ["Shipping", money(p.shipping_minor, p.currency)],
    ["Total", money(p.total_minor, p.currency)],
  ];
  const addr = `${p.ship_name}, ${p.ship_postal_code} ${p.ship_city}, ${p.ship_country}`;
  const cancel = p.cancel_until ? `You can cancel until ${utc(p.cancel_until)} from the order page.` : null;
  const text = [
    `Thank you. Order ${p.order_number} is paid.`,
    "",
    ...rows.map(([a, b]) => `${a}: ${b}`),
    `${taxLine("total")}.`,
    "",
    `Ships to: ${addr}`,
    cancel,
    "",
    `Order status: ${p.status_url}`,
    `Terms of sale: ${p.terms_url}`,
  ].filter((l) => l !== null).join("\n");
  const html = [
    `<p>Thank you. Order <strong>${esc(p.order_number)}</strong> is paid.</p>`,
    `<table>${rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>`,
    `<p>${taxLine("total")}.</p>`,
    `<p>Ships to: ${esc(addr)}</p>`,
    cancel ? `<p>${esc(cancel)}</p>` : "",
    `<p><a href="${esc(p.status_url)}">Order status</a> · <a href="${esc(p.terms_url)}">Terms of sale</a></p>`,
  ].join("\n");
  return { subject: `Receipt for order ${p.order_number}`, text, html };
}

export const orderReceipt = { name: "order_receipt", version: 1, paramKeys: RECEIPT_PARAM_KEYS, validate, render };
