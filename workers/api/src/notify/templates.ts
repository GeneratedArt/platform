// REL-505 (#84) notice templates, text and HTML. Params are fixed keys:
// order number, generic item name and size, the status link and the
// support page link. Never an image, attachment, piece title, kept or
// preview number, a date derived from data, a full address or a carrier
// link (shipped mail only).

import type { NoticeKind } from "./kinds";

export interface NoticeParams {
  order_number: string;
  item_name: string;
  size_label: string;
  status_url: string;
  support_url: string;
}
export const NOTICE_PARAM_KEYS = ["order_number", "item_name", "size_label", "status_url", "support_url"] as const;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function validateNotice(p: Record<string, unknown>): NoticeParams {
  for (const k of Object.keys(p)) if (!(NOTICE_PARAM_KEYS as readonly string[]).includes(k)) throw new Error(`unknown_param:${k}`);
  for (const k of NOTICE_PARAM_KEYS) if (typeof p[k] !== "string" || !(p[k] as string).length || (p[k] as string).length > 300) throw new Error(`bad_param:${k}`);
  if (!/^https:\/\//.test(p.status_url as string) || /[?&]t=/.test(p.status_url as string)) throw new Error("bad_param:status_url");
  if (!/^https:\/\/[^?#]+$/.test(p.support_url as string)) throw new Error("bad_param:support_url");
  return p as unknown as NoticeParams;
}

const COPY: Record<NoticeKind, { subject: (n: string) => string; lines: string[]; report?: boolean }> = {
  order_in_production: { subject: (n) => `Order ${n}: your print is in production`, lines: ["Our print partner has started making your print."] },
  order_delivered: { subject: (n) => `Order ${n}: delivered`, lines: ["The carrier reports that your print was delivered."], report: true },
  order_delivery_check: {
    subject: (n) => `Order ${n}: has your print arrived?`,
    lines: ["Your print should have arrived by now. This is an estimate based on the usual delivery time, not a carrier scan.", "If it has not arrived, or arrived damaged, please report a problem from your order page."],
    report: true,
  },
  order_issue_action_needed: { subject: (n) => `Order ${n}: we need your help`, lines: ["We could not send your print with the delivery details we have. Please check them on your order page."] },
  order_reprint_started: { subject: (n) => `Order ${n}: a new print is on its way`, lines: ["We are making a new print of your order."] },
};

export function renderNotice(kind: NoticeKind, p: NoticeParams): { subject: string; text: string; html: string } {
  const c = COPY[kind];
  const item = `${p.item_name}, ${p.size_label}`;
  const link = c.report ? "Order status and Report a problem" : "Order status";
  const text = [`Order ${p.order_number} (${item})`, "", ...c.lines, "", `${link}: ${p.status_url}`, `Help: ${p.support_url}`].join("\n");
  const html = [
    `<p>Order <strong>${esc(p.order_number)}</strong> (${esc(item)})</p>`,
    ...c.lines.map((l) => `<p>${esc(l)}</p>`),
    `<p><a href="${esc(p.status_url)}">${esc(link)}</a></p>`,
    `<p><a href="${esc(p.support_url)}">Help</a></p>`,
  ].join("\n");
  return { subject: c.subject(p.order_number), text, html };
}
