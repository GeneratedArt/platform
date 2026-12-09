// REL-507 (#85): `support_received`, in the REL-110 (#33) registry shape
// (S06 registers it next to NOTICE_TEMPLATE_DEFS). Reference, reply time
// and the support page only: never the description, photos or order data.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export interface SupportReceivedParams {
  request_ref: string;
  reply_within_days: number | null;
  support_url: string;
}
const KEYS = ["request_ref", "reply_within_days", "support_url"] as const;

export const supportReceived = {
  name: "support_received" as const,
  version: 1,
  paramKeys: KEYS,
  validate(p: Record<string, unknown>): SupportReceivedParams {
    for (const k of Object.keys(p)) if (!(KEYS as readonly string[]).includes(k)) throw new Error(`unknown_param:${k}`);
    if (typeof p.request_ref !== "string" || !/^SR-[0-9A-Z]{10}$/.test(p.request_ref)) throw new Error("bad_param:request_ref");
    if (p.reply_within_days !== null && (!Number.isInteger(p.reply_within_days) || (p.reply_within_days as number) < 0 || (p.reply_within_days as number) > 30)) throw new Error("bad_param:reply_within_days");
    if (typeof p.support_url !== "string" || !/^https:\/\/[^?#\s]+$/.test(p.support_url)) throw new Error("bad_param:support_url");
    return p as unknown as SupportReceivedParams;
  },
  render(p: SupportReceivedParams) {
    const when = p.reply_within_days === null ? "We will reply by email." : `We will reply by email within ${p.reply_within_days} working day${p.reply_within_days === 1 ? "" : "s"}.`;
    const lines = [`We received your support request ${p.request_ref}.`, when, "Please quote the reference if you write to us again."];
    return {
      subject: `Support request ${p.request_ref} received`,
      text: [...lines, "", `Help: ${p.support_url}`].join("\n"),
      html: [...lines.map((l) => `<p>${esc(l)}</p>`), `<p><a href="${esc(p.support_url)}">Help</a></p>`].join("\n"),
    };
  },
};
