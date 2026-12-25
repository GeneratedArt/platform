// Why an order is in a queue, how long it has waited, and what happens
// without a person. The automatic steps are the 5-minute jobs of src/cron.ts:
// the sweeper, open cancellations and attention deadlines.
import { amount, orderLink, prose, when, words } from "./ui";
import { h } from "../consumer/api";
import { waited, type QueueItem } from "./money";

// Why the order stopped (order_attention, #67) and what an operator does about it.
export const ATTENTION: Record<string, [why: string, next: string]> = {
  address: ["There is a problem with the delivery address.", "The customer can correct it on their order page. Or retry the supplier order with a corrected address, or refund."],
  asset: ["The supplier could not fetch the print file.", "Check the print file, then retry the supplier order."],
  master_unavailable: ["The print file is missing or is not the approved one.", "Refund the order. The file cannot be made again."],
  supplier_hold: ["The supplier has paused this order.", "Read the reason at the supplier. The pause ends by itself once they continue."],
  other: ["The print cannot go ahead by itself.", "Retry the supplier order, reprint or refund."],
};
export const ATTENTION_DETAIL: Record<string, string> = {
  dispute_closed: "A dispute closed, and the print still waits for a decision.",
  job_closed: "The print job was closed and the customer has no print yet.",
};
type Said = [why: string, next: string];

function attention(it: QueueItem): Said[] {
  if (!it.attention?.length) return [["No reason was recorded.", "None. Open the order and read its events."]];
  return it.attention.map((a) => {
    const why = ATTENTION_DETAIL[a.detail_code ?? ""] ?? (ATTENTION[a.reason] ?? ATTENTION.other)[0];
    if (a.blocked_at) return [why, "The deadline passed and the order could not be cancelled safely. Check it at the supplier, then decide."];
    const first = a.reason === "address" ? "The customer can correct the address. " : a.reason === "supplier_hold" ? "It goes on by itself if the supplier continues. " : "";
    return [why, `${first}Without a decision, refunded after ${when(a.deadline_at)}, unless the supplier may still print it or a dispute is open.`];
  });
}

const REPORTED: Record<string, string> = {
  damage: "The customer reports a damaged or wrong print.",
  not_received: "The customer reports that the print has not arrived.",
  address: "The customer reports a problem with the address.",
  other: "The customer reports a problem.",
};
function issues(it: QueueItem): Said[] {
  const [i, ...more] = it.issues ?? [];
  if (!i) return [];
  const why = i.source === "customer" ? (REPORTED[i.type] ?? REPORTED.other) : `An operator opened an issue: ${words(i.type)}.`;
  const from = i.support_ref ? ` Support request ${i.support_ref}, ${i.photos} photo${i.photos === 1 ? "" : "s"}.` : "";
  const others = more.length ? ` ${more.length} more open issue${more.length === 1 ? "" : "s"}.` : "";
  return [[why + from + others, i.type === "damage" || i.type === "not_received" ? "None. Decide between a reprint and a refund." : "None. Open the order and read the issue."]];
}

const UNSENT = "A print job that did not start is started again every 5 minutes.";
const STUCK: Record<string, Said> = {
  paid: ["The order is paid, and its print job has not started.", UNSENT],
  in_hold: ["The print is still waiting to be sent to the supplier.", UNSENT],
  submitting: ["The print was being sent, and the supplier has not confirmed it.", "The supplier is asked about it every 5 minutes."],
  cancel_requested: ["A cancel was started and is not finished.", "Checked again every 5 minutes."],
};
const NO_JOB: Said = ["The order is paid, but it has no print job.", "None. An alert is raised. Open the order and decide."];
function stuck(it: QueueItem): Said[] {
  const said = it.status === "paid" && it.has_print_job === false ? NO_JOB : STUCK[it.status];
  const waiting = (it.refunds_waiting ?? []).map((r): Said => [`A refund of ${amount(r.amount_minor, r.currency)} has not reached the payment provider.`, "Tried again every 5 minutes."]);
  return [...(said ? [said] : []), ...waiting];
}

const table = (said: (it: QueueItem) => Said[]) => ({
  head: ["Order", "State", "Why it is here", "Waiting", "Next automatic step"],
  rows: (it: QueueItem) => {
    const all = said(it);
    const cell = (n: 0 | 1) => h("div", {}, ...all.map((s) => prose(s[n])));
    return [[orderLink(it.id, it.order_ref), h("span", { class: "ga-pill" }, words(it.status)), cell(0), waited(it.waiting_since), cell(1)]];
  },
});
export const WHY_TABLES: Record<string, ReturnType<typeof table>> = { needs_attention: table(attention), issues: table(issues), stuck: table(stuck) };

export const EMPTY: Record<string, [title: string, text: string]> = {
  needs_attention: ["No order needs attention right now.", "Orders move on by themselves until something stops them, such as an address the supplier refuses. The order then appears here and an alert is sent."],
  issues: ["No order has an open issue.", "An order appears here when a customer reports a problem or an operator opens an issue."],
  refund_failed: ["No failed refund is waiting.", "An order appears here when the payment provider could not return the customer's money."],
  disputed: ["No dispute is open.", "An order appears here when a customer's bank disputes the payment."],
  stuck: ["No order is stuck.", "An order appears here when it has not moved for two hours, or when a refund has not reached the payment provider for two hours."],
  all: ["There is no paid order yet.", "An order appears here once it is paid."],
};
