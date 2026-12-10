// Template `sign_in_code` (REL-110 #33, used by REL-103 #43).
// The code appears in the body, never in the subject. No link: link
// scanners would consume a single-use link.
import { layout, type RenderedMail } from "./layout";

export interface SignInCodeParams {
  code: string;
  expires_minutes: number;
}

export const signInCode = {
  name: "sign_in_code" as const,
  version: 1,
  paramKeys: ["code", "expires_minutes"] as const,
  validate(p: Record<string, unknown>): SignInCodeParams {
    if (typeof p.code !== "string" || !/^[0-9]{6}$/.test(p.code)) throw new Error("bad_param:code");
    if (typeof p.expires_minutes !== "number" || !Number.isInteger(p.expires_minutes) || p.expires_minutes < 1 || p.expires_minutes > 60) {
      throw new Error("bad_param:expires_minutes");
    }
    return { code: p.code, expires_minutes: p.expires_minutes };
  },
  render(p: SignInCodeParams): RenderedMail {
    return layout("Your GeneratedArt sign-in code", {
      paragraphs: [
        "Enter this 6-digit code on the page where you asked for it:",
        `The code works once, for ${p.expires_minutes} minutes. There is no password.`,
      ],
      highlight: p.code,
      footer: "If you did not ask for this code, you can ignore this message. Nobody can sign in without the code.",
    });
  },
};
