// REL-505 (#84): notice kinds, their dedupe-key rule and when one is stale.

export const NOTICE_KINDS = ["order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const dedupeKey = {
  in_production: (orderId: string, jobSeq: number) => `${orderId}:order_in_production:${jobSeq}`,
  delivered: (orderId: string) => `${orderId}:order_delivered`,
  // The first print's key has no number, as rows from before had none.
  delivery_check: (orderId: string, jobSeq: number) => `${orderId}:order_delivery_check${jobSeq > 1 ? `:${jobSeq}` : ""}`,
  issue_action_needed: (orderId: string, issueId: string) => `${orderId}:order_issue_action_needed:${issueId}`,
  reprint_started: (orderId: string, jobSeq: number) => `${orderId}:order_reprint_started:${jobSeq}`,
};

export const MAX_ATTEMPTS = 5;
export const STALE_AFTER_S = 24 * 3600; // past send_after: never announce old news
export const SENDING_LEASE_S = 10 * 60;

export function disabledKinds(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}
export function deliveryCheckDelayS(raw: string | undefined): number {
  const n = Number(raw ?? "3");
  return (Number.isFinite(n) && n >= 0 && n <= 30 ? n : 3) * 86400;
}
