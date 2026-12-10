// REL-507 (#85): what the confirmation says applies. The inputs are owner
// values from the REL-408 (#56) policy; none has an engineering default,
// so with a value unset the answer is not_applicable and no number is shown.
import type { Env } from "../types";

export const SUPPORT_CATEGORIES = ["damaged", "wrong_item", "not_arrived", "quality", "return", "order_question", "privacy", "other"] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export type PolicyFlag = "within_window" | "outside_window" | "not_applicable";

const WINDOWED: ReadonlySet<SupportCategory> = new Set(["damaged", "wrong_item", "quality", "return"]);
const DAY = 86_400;

const int = (raw: string | undefined, max: number): number | null => {
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};

export function policyConfig(env: Env) {
  return {
    claimWindowDays: int(env.SUPPORT_CLAIM_WINDOW_DAYS, 365),
    returnsAccepted: env.SUPPORT_RETURNS_ACCEPTED === "1" ? true : env.SUPPORT_RETURNS_ACCEPTED === "0" ? false : null,
    replyWithinDays: int(env.SUPPORT_REPLY_DAYS, 30),
    photoRetentionDays: int(env.SUPPORT_PHOTO_RETENTION_DAYS, 3650),
  };
}

export function policyFlag(env: Env, category: SupportCategory, deliveredAt: number | null, now: number): PolicyFlag {
  const cfg = policyConfig(env);
  if (!WINDOWED.has(category) || cfg.claimWindowDays === null || deliveredAt === null) return "not_applicable";
  if (category === "return" && cfg.returnsAccepted === false) return "outside_window";
  return now - deliveredAt <= cfg.claimWindowDays * DAY ? "within_window" : "outside_window";
}

// Codes, not sentences: the page owns the words (S05) and the policy page
// (#56) owns the terms. No code promises a reprint or a refund.
export function nextSteps(category: SupportCategory, flag: PolicyFlag, hasOrder: boolean): string[] {
  const s = ["we_review"];
  if (hasOrder) s.push("track_on_order_page");
  if (category === "not_arrived") s.push("carrier_check");
  if (flag === "within_window") s.push("resolution_by_reprint_or_refund_if_eligible");
  if (flag === "outside_window") s.push("outside_window_policy_applies");
  if (category === "privacy") s.push("privacy_request_route");
  s.push("reply_by_email");
  return s;
}
