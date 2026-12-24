// The money tabs of /admin/orders/: failed refunds, open disputes and the
// daily match (#79). Each row says how much, why, and what to do next. The
// steps follow docs/release/runbooks/reconciliation.md and ops-workbench.md.
import { api, h, announce } from "../consumer/api";
import { age, amount, facts, notFound, onMore, orderLink, problem, prose, scrollTable, sentence, status, table, when, words, type Facts } from "./ui";

export interface QueueItem {
  id: string;
  order_ref: string;
  status: string;
  queue: string;
  age_minutes: number;
  country: string;
  recipient_masked: string;
  flags: string[];
  dispute_due_by?: number;
  /** When the wait of this queue began; not on All orders. */
  waiting_since?: number;
  attention?: { reason: string; detail_code: string | null; deadline_at: number; blocked_at: number | null }[];
  issues?: { type: string; source: string; support_ref: string | null; photos: number }[];
  has_print_job?: boolean;
  refunds_waiting?: { amount_minor: number; currency: string }[];
  refunds_failed?: { amount_minor: number; currency: string; failure_code: string | null; failed_at: number; second_payment: boolean }[];
  disputes?: { amount_minor: number; currency: string; reason_code: string | null; status: string; due_by: number | null }[];
}
type Row = (Node | string)[];
export const waited = (since: number | undefined) => (since === undefined ? "—" : age(Math.max(0, Math.floor((Date.now() / 1000 - since) / 60))));

const REFUND_AGAIN = "Refund once more from the order. If that fails too, pay the customer another way and add a note to the order.";
// Refund on the order only ever pays back the order's own payment.
const REFUND_SECOND = "Refund it at the payment provider. Do not use Refund on the order: that pays back the first payment and can cancel the print.";
const REFUND_CAUSES: Record<string, [why: string, next?: string]> = {
  expired_or_canceled_card: ["The card is expired or cancelled."],
  lost_or_stolen_card: ["The card was reported lost or stolen."],
  declined: ["The customer's bank declined the refund."],
  insufficient_funds: ["Our balance at the payment provider was too low.", "Top up the balance, then refund again from the order."],
  provider_refused: ["The payment provider refused the refund."],
  provider_refunded_first: ["Money had already been returned at the payment provider.", "Compare the refunds there with this order before refunding again."],
};
const DISPUTE_CAUSES: Record<string, string> = {
  fraudulent: "The cardholder says they did not make this payment.",
  unrecognized: "The cardholder does not recognise this payment.",
  product_not_received: "The cardholder says the print did not arrive.",
  product_unacceptable: "The cardholder says the print was damaged or not as described.",
  duplicate: "The cardholder says they were charged twice.",
  credit_not_processed: "The cardholder says a refund did not arrive.",
};
function disputeStep(state: string, due: number | null): string {
  if (state.endsWith("under_review")) return "Evidence is sent. Wait for the bank's decision.";
  if (due !== null && due * 1000 < Date.now()) return "The date has passed. Check the outcome at the payment provider.";
  return "Send evidence at the payment provider before the date. Refunds wait until the dispute closes.";
}

export const MONEY_TABLES: Record<string, { head: string[]; rows: (it: QueueItem) => Row[] }> = {
  refund_failed: {
    head: ["Order", "Amount", "Why it is here", "Waiting", "Failed", "Next step"],
    rows: (it) => {
      const link = () => orderLink(it.id, it.order_ref);
      if (!it.refunds_failed?.length) return [[link(), "—", prose("The order is marked refund failed, but no failed refund is owed."), waited(it.waiting_since), "—", prose("Open the order and read its refunds.")]];
      return it.refunds_failed.map((r) => {
        const code = r.failure_code ?? "failed";
        const [why, next] = REFUND_CAUSES[code] ?? [code === "failed" || code === "unknown" ? "The payment provider gave no cause." : `${sentence(code)}.`];
        return [link(), amount(r.amount_minor, r.currency), prose(r.second_payment ? `This is a second payment for the order. ${why}` : why), waited(r.failed_at), when(r.failed_at), prose(r.second_payment ? REFUND_SECOND : (next ?? REFUND_AGAIN))];
      });
    },
  },
  disputed: {
    head: ["Order", "Amount", "Why it is here", "Waiting", "Respond by", "Next step"],
    rows: (it) => {
      const link = () => orderLink(it.id, it.order_ref);
      if (!it.disputes?.length) return [[link(), "—", prose("The order is marked disputed, but no open dispute is recorded."), waited(it.waiting_since), "—", prose("Check the payment at the payment provider.")]];
      return it.disputes.map((d) => [
        link(),
        amount(d.amount_minor, d.currency),
        prose(DISPUTE_CAUSES[d.reason_code ?? ""] ?? (d.reason_code ? `${sentence(d.reason_code)}.` : "The bank gave no cause.")),
        waited(it.waiting_since),
        d.due_by ? when(d.due_by) : "No date given",
        prose(disputeStep(d.status, d.due_by)),
      ]);
    },
  },
};

interface Mismatch {
  kind: string;
  severity: string;
  order_id: string | null;
  order_ref: string | null;
  currency: string | null;
  provider_ref: string | null;
  expected: Facts | null;
  actual: Facts | null;
  first_seen_at: number;
}
interface Reconciliation {
  items: Mismatch[];
  next_cursor: string | null;
  last_run: { started_at: number; state: string; error: string | null } | null;
  report: { last_ok_at: number | null };
}

const KINDS: Record<string, [what: string, next: string]> = {
  orphan_charge: ["A payment without an order.", "Find the payment at the payment provider. Refund it there if no order claims it."],
  duplicate_charge: ["A second payment for an order that is already paid.", "Refund the second payment at the payment provider."],
  missing_payment: ["The order is paid here, but the payment provider has no completed payment.", "Hold the print. Check that the provider account is the right one, then escalate."],
  amount_or_currency_mismatch: ["The amount or currency differs from the payment provider's.", "Stop and escalate. Do not change the order."],
  orphan_refund: ["A refund at the payment provider that is not recorded here.", "Find out who made it. Record or reverse it with the owner."],
  missing_refund: ["A refund recorded here that the payment provider does not know.", "The customer may not have the money. Find out why before refunding at the payment provider."],
  refund_state_mismatch: ["A refund's state or amount differs from the payment provider's.", "Send the refund's event again from the payment provider."],
  refund_sum_exceeds_captured: ["More was refunded than was paid.", "Escalate to finance."],
  dispute_unflagged: ["A dispute that is not recorded here.", "Send the dispute's event again from the payment provider, then answer the dispute."],
  dispute_state_mismatch: ["A dispute is open here but not at the payment provider.", "Send the dispute's event again from the payment provider. The order waits until it closes."],
  duplicate_supplier_order: ["The supplier has two orders for one print job.", "Cancel the extra order at the supplier."],
  orphan_supplier_order: ["A supplier order without an open print job.", "Check it at the supplier. Cancel it if it is not ours or the customer has the money back."],
  missing_supplier_order: ["A print job the supplier does not know.", "Open the order, then retry the supplier order or reprint."],
  mode_mismatch: ["A test record among live ones, or a live one among tests.", "Check the keys of the payment provider account."],
  order_status_mismatch: ["Paid at the payment provider, but the order still waits for payment.", "Look again in 5 minutes. The order is normally updated by itself."],
  supplier_state_ahead: ["The supplier is further along than the order shows.", "Look again later. The order is normally updated by itself."],
};

/** Fills the Reconciliation tab from GET /v1/admin/reconciliation: every open mismatch, with or without an order. */
export async function listMismatches(list: HTMLElement, more: HTMLElement): Promise<void> {
  const rows: Mismatch[] = [];
  let cursor: string | null = null;
  const load = async (): Promise<void> => {
    const r = await api<Reconciliation>("GET", `/v1/admin/reconciliation?state=open${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (!list.isConnected) return; // another list was opened meanwhile
    if (r.status === 404) return notFound();
    if (!r.ok) return list.replaceChildren(problem("The list did not load. Reload the page to try again."));
    rows.push(...r.data.items);
    cursor = r.data.next_cursor;
    more.hidden = !cursor;
    const { last_run: run, report } = r.data;
    const ok = report.last_ok_at;
    const last = run && run.state !== "ok" ? ` The latest check started ${when(run.started_at)} and is ${run.state === "partial" ? "not complete" : words(run.state)}${run.error ? ` (${words(run.error)})` : ""}.` : "";
    list.replaceChildren(
      h("p", { class: "ga-note" }, "Once a day our payments, refunds, disputes and print jobs are compared with the payment provider and the supplier."),
      h("p", { class: "ga-meta" }, (ok ? `Last successful check: ${when(ok)}.` : `No daily check has finished yet, so ${run ? "this list may not be complete" : "nothing has been compared"}.`) + last),
      ...(rows.length
        ? [
            scrollTable(
              "Open mismatches",
              table(
                "Open mismatches",
                ["What is wrong", "Expected", "Actual", "Provider reference", "First seen", "Order", "Next step"],
                rows.map((m) => {
                  const [what, next] = KINDS[m.kind] ?? [`${sentence(m.kind)}.`, "See the reconciliation runbook."];
                  return [
                    prose(`${m.severity === "critical" ? "Critical: " : ""}${what}`),
                    facts(m.expected, m.currency, "No record here"),
                    facts(m.actual, m.currency, "—"),
                    m.provider_ref ?? "—",
                    when(m.first_seen_at),
                    m.order_id && m.order_ref ? orderLink(m.order_id, m.order_ref) : "No order",
                    prose(next),
                  ];
                }),
              ),
            ),
          ]
        : ok
          ? [h("p", { class: "ga-meta" }, "No open mismatch.")]
          : []),
    );
    if (!list.closest("[hidden]")) announce(status, `${rows.length} open mismatch${rows.length === 1 ? "" : "es"}.`);
  };
  onMore(more, load);
  await load();
}
