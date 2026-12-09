// Template `export_ready` (REL-310 #94). Says an export is ready and links
// to /account/privacy/. No token, no data, no object key.
import { layout, type RenderedMail } from "./layout";

export interface ExportReadyParams {
  expires_days: number;
}

export const exportReady = {
  name: "export_ready" as const,
  version: 1,
  paramKeys: ["expires_days"] as const,
  validate(p: Record<string, unknown>): ExportReadyParams {
    const d = p.expires_days;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 30) throw new Error("bad_param:expires_days");
    return { expires_days: d };
  },
  render(p: ExportReadyParams): RenderedMail {
    return layout("Your GeneratedArt export is ready", {
      paragraphs: [
        "The copy of your data you asked for is ready.",
        `Sign in at generatedart.com/account/privacy/ to download it. The files are removed after ${p.expires_days} days.`,
        "Nothing is attached to this message and it contains no link that signs you in.",
      ],
      footer: "If you did not ask for this, sign in and check your account, or reply to this message.",
    });
  },
};
