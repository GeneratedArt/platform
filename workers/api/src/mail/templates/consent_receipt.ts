// Template `consent_receipt` (REL-302 #44). Mailed once per given consent
// event, once the account has a verified address. Carries the receipt in
// plain words; no artwork input can reach it (closed params).
import { layout, type RenderedMail } from "./layout";

export interface ConsentReceiptParams {
  receipt_id: string;
  purpose_title: string;
  purpose_text: string;
  given_at: string;
  recipients: string;
  retention: string;
  withdraw_url: string;
  policy_version: string;
}

const str = (v: unknown, max: number, name: string): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Error(`bad_param:${name}`);
  return v;
};

export const consentReceipt = {
  name: "consent_receipt" as const,
  version: 1,
  paramKeys: ["receipt_id", "purpose_title", "purpose_text", "given_at", "recipients", "retention", "withdraw_url", "policy_version"] as const,
  validate(p: Record<string, unknown>): ConsentReceiptParams {
    const withdraw_url = str(p.withdraw_url, 200, "withdraw_url");
    if (!/^https:\/\/[a-z0-9.-]+\/account\/privacy\/$/.test(withdraw_url)) throw new Error("bad_param:withdraw_url");
    return {
      receipt_id: str(p.receipt_id, 64, "receipt_id"),
      purpose_title: str(p.purpose_title, 120, "purpose_title"),
      purpose_text: str(p.purpose_text, 600, "purpose_text"),
      given_at: str(p.given_at, 40, "given_at"),
      recipients: str(p.recipients, 600, "recipients"),
      retention: str(p.retention, 400, "retention"),
      withdraw_url,
      policy_version: str(p.policy_version, 40, "policy_version"),
    };
  },
  render(p: ConsentReceiptParams): RenderedMail {
    return layout(`Your consent receipt: ${p.purpose_title}`, {
      paragraphs: [
        `This is a record of what you agreed to on GeneratedArt, given at ${p.given_at}.`,
        `What you agreed to: ${p.purpose_text}`,
        `Who receives data: ${p.recipients}`,
        `How long it is kept: ${p.retention}`,
        `To withdraw, sign in and open Account, Privacy: ${p.withdraw_url}`,
        `Receipt id ${p.receipt_id} · policy ${p.policy_version}. This receipt holds no measured value: no heart rate, no times from your window and no device name.`,
      ],
      footer: "If you did not give this consent, reply to this message and we will look into it.",
    });
  },
};
