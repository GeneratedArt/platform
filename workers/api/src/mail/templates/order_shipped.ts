// Template `order_shipped` (REL-503 #63, S07): the text and subject are
// S07's renderOrderShipped; this adds the HTML part and closed params so it
// sits in the REL-110 (#33) registry. Order number, carrier, tracking and
// status links only: no artwork, address or amount.
import { renderOrderShipped, type ShippedMail } from "../../orders/notify";
import { escapeHtml, type RenderedMail } from "./layout";

type Params = ShippedMail["params"];
const KEYS = ["order_number", "carrier", "tracking_url", "status_url"] as const;
const https = (v: unknown) => typeof v === "string" && /^https:\/\/[^\s]+$/.test(v);

export const orderShipped = {
  name: "order_shipped" as const,
  version: 1,
  paramKeys: KEYS,
  validate(p: Record<string, unknown>): Params {
    if (typeof p.order_number !== "string" || !/^[A-Z0-9-]{4,24}$/.test(p.order_number)) throw new Error("bad_param:order_number");
    if (p.carrier !== null && (typeof p.carrier !== "string" || p.carrier.length > 60)) throw new Error("bad_param:carrier");
    if (p.tracking_url !== null && !https(p.tracking_url)) throw new Error("bad_param:tracking_url");
    // The status link carries its token in the fragment only (REL-405).
    if (!https(p.status_url) || /[?&]t=/.test(p.status_url as string)) throw new Error("bad_param:status_url");
    return { order_number: p.order_number, carrier: (p.carrier as string | null) ?? null, tracking_url: (p.tracking_url as string | null) ?? null, status_url: p.status_url as string };
  },
  render(p: Params): RenderedMail {
    const { subject, text } = renderOrderShipped(p);
    const html = text
      .split("\n")
      .map((line) => {
        const m = /^(.*?)(https:\/\/\S+)$/.exec(line);
        return m ? `<p>${escapeHtml(m[1])}<a href="${escapeHtml(m[2])}" rel="noreferrer">${escapeHtml(m[2])}</a></p>` : `<p>${escapeHtml(line)}</p>`;
      })
      .join("\n");
    return { subject, text, html };
  },
};
