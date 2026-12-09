// Template `order_lookup_code` (REL-105 #78). The code and its lifetime
// only: no order number, no order detail, no artwork. No link.
import { layout, type RenderedMail } from "./layout";

export interface OrderLookupCodeParams {
  code: string;
  expires_minutes: number;
}

export const orderLookupCode = {
  name: "order_lookup_code" as const,
  version: 1,
  paramKeys: ["code", "expires_minutes"] as const,
  validate(p: Record<string, unknown>): OrderLookupCodeParams {
    if (typeof p.code !== "string" || !/^[0-9]{6}$/.test(p.code)) throw new Error("bad_param:code");
    if (typeof p.expires_minutes !== "number" || !Number.isInteger(p.expires_minutes) || p.expires_minutes < 1 || p.expires_minutes > 60) {
      throw new Error("bad_param:expires_minutes");
    }
    return { code: p.code, expires_minutes: p.expires_minutes };
  },
  render(p: OrderLookupCodeParams): RenderedMail {
    return layout("Your GeneratedArt order code", {
      paragraphs: [
        "Someone asked to look up an order with this email address. Enter this 6-digit code on the order lookup page:",
        `The code works once, for ${p.expires_minutes} minutes.`,
      ],
      highlight: p.code,
      footer: "If you did not ask for this, you can ignore this message. Nobody can open the order without the code.",
    });
  },
};
