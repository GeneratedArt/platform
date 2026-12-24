// What each order action will do, said before it is confirmed, and what it
// did, said after. The words follow src/admin/orders.ts and the order
// functions it calls (refunds, cancel, attention, outbox): change both together.
import { money, sentence, words } from "./ui";

export interface ActionOrder {
  status: string;
  snapshot: { currency: string };
  payment: { refundable_minor: number; dispute?: { status: string } };
  jobs: { state: string; supplier_ref: string | null }[];
  lines: unknown[];
  attention: unknown;
  issues: { state: string }[];
}
export interface Plan {
  lead?: string;
  happens: string[];
  submit?: string;
  close?: string;
  reasonLabel?: string;
  reasonHelp?: string;
}
export interface ActionResult {
  result?: string | null;
  order_status?: string | null;
  amount_minor?: number;
}

const ENDED = ["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"];
const NOT_SHIPPED = ["queued", "held", "submitting", "submitted", "in_production", "cancel_requested"];
const refused = (why: string, close?: string): Plan => ({ happens: [`${why} The server refuses this, and nothing changes.`], close });

export function plan(o: ActionOrder, action: string, admin: boolean): Plan {
  const job = o.jobs.at(-1);
  const left = o.payment.refundable_minor;
  // A colleague can refund a part while this page is open. The server takes what is left at that moment.
  const all = `(${money(left, o.snapshot.currency)} when this page was loaded)`;
  const disputed = o.status === "disputed" || (!!o.payment.dispute && !["won", "lost", "warning_closed"].includes(o.payment.dispute.status));
  const unsent = !!job && !job.supplier_ref && ["queued", "held"].includes(job.state);
  switch (action) {
    case "refund": {
      const close = "Close without refunding";
      if (disputed) return refused("This order is disputed.", close);
      if (left <= 0) return refused("Nothing is left to refund.", close);
      const live = !!job && NOT_SHIPPED.includes(job.state);
      return {
        lead: "The money goes back to the card the customer paid with, through the payment provider. A refund that has been sent cannot be taken back.",
        happens: [
          "One refund is recorded and sent to the payment provider. Pressing twice cannot refund twice.",
          ...(live
            ? [
                unsent
                  ? `Refunding all that is left ${all} cancels the order first, because the print has not been sent. The customer gets an email that it is cancelled.`
                  : `Refunding all that is left ${all} asks the supplier to cancel the print first. The money goes back only once the supplier confirms.`,
                "A smaller amount leaves the print as it is.",
              ]
            : []),
          "No email is sent about the refund itself.",
          "If the money cannot be returned, the order appears under Refund failed and a person pays the customer another way.",
        ],
        close,
      };
    }
    case "cancel": {
      const close = "Keep the order";
      if (disputed) return refused("This order is disputed.", close);
      if (ENDED.includes(o.status)) return refused("This order is already cancelled or refunded.", close);
      if (["shipped", "delivered"].includes(o.status) || ["shipped", "delivered"].includes(job?.state ?? "")) return refused("The print has already left. Use Refund instead.", close);
      if (!job || ["cancelled", "failed"].includes(job.state)) return refused("There is no print job to cancel. Use Refund instead.", close);
      const again = o.jobs.some((j) => ["shipped", "delivered"].includes(j.state)) ? ["The customer already has an earlier print of this order. The refund is for the whole order."] : [];
      if (unsent)
        return {
          lead: "The print has not been sent to the supplier.",
          happens: [
            "The print job is withdrawn. If it turns out that the supplier has it, the supplier is asked to cancel it instead.",
            ...(left > 0 ? [`All that is left ${all} goes back to the card the customer paid with.`] : []),
            ...again,
            "The customer gets an email that the order is cancelled.",
          ],
          submit: left > 0 ? "Cancel and refund" : undefined,
          close,
        };
      return {
        lead: "The supplier has this print, or is about to get it.",
        happens: [
          "The supplier is asked to cancel the print. Without a clear answer, it is asked again every 5 minutes.",
          `If the supplier confirms, ${left > 0 ? `all that is left ${all} is refunded` : "the order is cancelled"} and the customer gets an email.`,
          ...again,
          "If the supplier refuses, nothing is refunded and the print goes on.",
        ],
        submit: "Ask the supplier to cancel",
        close,
      };
    }
    case "reprint": {
      const close = "Close without a reprint";
      if (disputed) return refused("This order is disputed.", close);
      if (ENDED.includes(o.status)) return refused("This order is cancelled or refunded.", close);
      if (!job) return refused("There is no first print to repeat.", close);
      if (!["delivered", "cancelled", "failed"].includes(job.state)) return refused(`The last print job is still open (${words(job.state)}). A reprint is possible once it is delivered, cancelled or failed.`, close);
      return {
        lead: "The customer pays nothing.",
        happens: [
          `A new print job is made from the same print file, for the address of the last print.${o.lines.length > 1 ? " It prints every print of the order that is not refunded." : ""}`,
          "It goes to the supplier straight away, without the waiting time of a new order.",
          "The customer gets an email that a new print is being made.",
        ],
        submit: "Order a reprint",
        close,
      };
    }
    case "resubmit": {
      const close = "Close without retrying";
      if (!o.attention) return refused("This order is not waiting for a decision.", close);
      if (job?.supplier_ref) return refused("The supplier already has this print. Continue at the supplier.", close);
      if (job && !["held", "failed"].includes(job.state)) return refused(`The print job is ${words(job.state)}.`, close);
      return {
        happens: [
          "The same print job is sent to the supplier again, for the address on the order or the one you correct here.",
          "The deadline for a decision is taken off the order.",
          "The customer pays nothing.",
        ],
        close,
      };
    }
    case "resend_mail":
      return {
        lead: "The email goes to the address on the order. Nothing about the order changes.",
        happens: [
          "The receipt and the cancellation email are sent only if they were not sent before.",
          "The other emails are sent again, except one that no longer fits the order, such as In production after the print has shipped.",
        ],
        close: "Close without sending",
      };
    case "note":
      return {
        happens: [
          admin
            ? "The note is shown on this order to the admin role. The support role sees that an admin wrote one, and not what it says. The customer cannot read it."
            : "The note is shown on this order to everyone who can open the workbench. The customer cannot read it.",
          "Nothing else changes, and nobody is emailed.",
        ],
        reasonLabel: "Note",
        reasonHelp: "10 to 500 characters. Also kept in the audit log. Do not paste customer messages, addresses or card details.",
      };
    case "open_issue":
      return {
        happens: ["The order stays in the Issues queue until the issue is resolved.", "The customer's order page shows that a problem is reported. A signed-in customer can read what you write here.", "Nothing is refunded or printed, and nobody is emailed."],
        reasonLabel: "What is wrong",
        reasonHelp: "10 to 500 characters. The customer can read this. Also kept in the audit log.",
      };
    case "resolve_issue":
      if (!o.issues.some((i) => i.state === "open")) return refused("This order has no open issue.");
      return {
        happens: ["The issue is closed. The order leaves the Issues queue once it has no other open issue.", "A support request behind the issue stays open. Resolve it on its own page.", "Nothing is refunded or printed, and nobody is emailed."],
      };
  }
  return { happens: [] };
}

const MAIL_NAMES: Record<string, string> = {
  receipt: "receipt",
  cancelled: "cancellation email",
  order_in_production: "In production email",
  order_delivered: "Delivered email",
  order_delivery_check: "Delivery check email",
  order_issue_action_needed: "Action needed email",
  order_reprint_started: "Reprint started email",
};
const DONE: Record<string, string> = {
  cancelled: "The order is cancelled. Any refund is listed under Payment.",
  cancel_pending: "The cancel is not finished. Nothing is refunded until it is clear that nothing will be printed. This is checked again every 5 minutes.",
  reprinted: "A new print job was made. It is listed under Production.",
  resubmitted: "The print job waits to be sent to the supplier again.",
  noted: "Your note is on the order, under Notes.",
  issue_opened: "The issue is open and listed under Issues.",
  issue_resolved: "The issue is closed.",
};
function mailed(result: string): { text: string; warn?: boolean } | null {
  const m = /^(.+)_(sent|already|skipped|pending|deferred|busy|suppressed|failed)$/.exec(result);
  if (!m || !MAIL_NAMES[m[1]]) return null;
  const name = MAIL_NAMES[m[1]];
  switch (m[2]) {
    case "sent":
      return { text: `The ${name} was sent.` };
    case "already":
    case "skipped":
      return { text: `The ${name} was not sent, because it was sent before.`, warn: true };
    case "suppressed":
      return { text: `The ${name} was not sent. It no longer fits the order, or this email or address is blocked.`, warn: true };
    case "failed":
      return { text: `The ${name} could not be sent.`, warn: true };
  }
  return { text: `The ${name} is waiting to be sent.`, warn: true };
}
/** What the server answered, in words, with the order's status now. `sum` is the money it refunded. */
export function outcome(d: ActionResult, sum: string): { text: string; warn?: boolean } {
  if (!d.result || d.result === "pending") return { text: "The server is still working on this request. Reload the page to see the result.", warn: true };
  const said = mailed(d.result) ?? { text: d.result === "refund_requested" ? `The refund of ${sum} was requested. Its state is under Payment.` : d.result === "cancelled" && d.amount_minor ? `The order is cancelled. ${sum} goes back to the card. The refund is listed under Payment.` : (DONE[d.result] ?? `${sentence(d.result)}.`), ...(d.result === "cancel_pending" ? { warn: true } : {}) };
  return d.order_status ? { ...said, text: `${said.text} Order status: ${words(d.order_status)}.` } : said;
}
