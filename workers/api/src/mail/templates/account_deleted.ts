// Template `account_deleted` (REL-309 #77). Sent once, before the
// address itself is deleted. Names what went, what stays and the tails;
// no artwork, no order detail.
import { layout, type RenderedMail } from "./layout";

export interface AccountDeletedParams {
  deletion_ref: string;
  backups_days: number;
  logs_days: number;
  orders_in_production: number;
}

export const accountDeleted = {
  name: "account_deleted" as const,
  version: 1,
  paramKeys: ["deletion_ref", "backups_days", "logs_days", "orders_in_production"] as const,
  validate(p: Record<string, unknown>): AccountDeletedParams {
    if (typeof p.deletion_ref !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(p.deletion_ref)) throw new Error("bad_param:deletion_ref");
    for (const k of ["backups_days", "logs_days", "orders_in_production"] as const) {
      if (typeof p[k] !== "number" || !Number.isInteger(p[k]) || (p[k] as number) < 0 || (p[k] as number) > 365) throw new Error(`bad_param:${k}`);
    }
    return p as unknown as AccountDeletedParams;
  },
  render(p: AccountDeletedParams): RenderedMail {
    const paragraphs = [
      "Your GeneratedArt account is deleted. Your kept pieces, their recipes and previews, your drafts and this email address as a sign-in are gone now.",
      p.orders_in_production > 0
        ? `${p.orders_in_production === 1 ? "One order is" : `${p.orders_in_production} orders are`} already being made. It will be finished and delivered; its delivery details and the file it was printed from are deleted after the reprint window.`
        : "You had no order in production, so nothing waits.",
      `A record of each consent you gave and withdrew stays, under a random id that no longer points to you. Backups are overwritten after ${p.backups_days} days and server logs after ${p.logs_days} days.`,
      `Reference: ${p.deletion_ref}`,
    ];
    return layout("Your GeneratedArt account is deleted", { paragraphs, footer: "This is the last message sent to this address. There is nothing to click." });
  },
};
