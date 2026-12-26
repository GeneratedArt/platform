/**
 * Cancel an order (REL-406 #66 API, REL-504 #68 dialog) on /orders/view/.
 * Until when it is possible, one confirmation, one request per decision
 * (Idempotency-Key kept until answered), and the refusal reason in words
 * with the way to report a problem.
 */
import { consumerJson, ApiError } from "../lib/consumerApi";
import { announce, focusHeading } from "../lib/a11y";
import { cancelFailure, cancelGone, dateWithZone, formatPrice, readByOwner, refusalText, type CancelOutcome, type OrderRead } from "../checkout/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Cancel an order nobody has paid. `unpaid_only`: one paid a moment ago is left as it is, never refunded by mistake. */
export async function cancelUnpaid(id: string): Promise<CancelOutcome> {
  try {
    await consumerJson(`/v1/orders/${id}/cancel`, { method: "POST", body: { unpaid_only: true, reason_code: "changed_mind" }, headers: { "Idempotency-Key": `unpaid-${crypto.randomUUID()}` } });
    return "cancelled";
  } catch (e) {
    const code = e instanceof ApiError ? e.code : "";
    return code === "already_paid" || code === "payment_pending" ? code : "failed";
  }
}

export interface CancelStore { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void }

export function cancelSection(id: string, tz: string, store: CancelStore, reload: () => Promise<void>): { paint: (o: OrderRead) => void } {
  const dlg = $<HTMLDialogElement>("ga-ord-cx-dlg"), open = $<HTMLButtonElement>("ga-ord-cx-open");
  const yes = $<HTMLButtonElement>("ga-ord-cx-yes"), no = $<HTMLButtonElement>("ga-ord-cx-no");
  const keyName = `ga.order.cancel.key.${id}`;
  let refused: string | null = null; // a refusal the server answered without keeping a request
  let busy = false;

  function paint(o: OrderRead) {
    const can = !!o.actions?.can_cancel;
    const state = o.cancellation?.state;
    const pending = state === "requested" || state === "supplier_cancel_pending";
    const reason = state === "refused" ? (o.cancellation!.refusal_reason ?? "") : refused;
    const showRefused = !can && !pending && reason !== null && state !== "confirmed";
    // Gone once the order is with the print partner: say why, and what to do instead.
    const gone = can || pending ? null : cancelGone(o);
    $("ga-ord-cancel").hidden = !gone && !showRefused;
    $("ga-ord-cx-why").hidden = !gone || showRefused;
    $("ga-ord-cx-why").textContent = gone ?? "";
    $("ga-ord-cx-instead").hidden = !gone;
    $("ga-ord-cx-leaves").hidden = o.status === "shipped";
    $("ga-ord-cx-off").hidden = $("ga-ord-cx-offwhy").hidden = $("ga-ord-cx-more").hidden = !gone || o.status === "shipped" || !readByOwner(o);
    open.hidden = !can;
    const until = o.actions?.cancel_until;
    $("ga-ord-cx-text").textContent = can
      ? (until ? `You can cancel until ${dateWithZone(until, tz)} and get a full refund. After that your print is being made.` : "You can cancel until production starts and get a full refund.")
      : pending ? "You asked to cancel. We have asked our print partner to stop; this page shows the answer." : "";
    $("ga-ord-cx-text").hidden = !can && !pending;
    $("ga-ord-cx-refused").hidden = !showRefused;
    if (showRefused) $("ga-ord-cx-reason").textContent = refusalText(reason);
    $("ga-ord-cx-sum").textContent = `We refund ${formatPrice(o.total_minor, o.currency)} to the card you paid with. This cannot be undone.`;
  }
  function error(msg: string | null) {
    const box = $("ga-ord-cx-err");
    box.hidden = !msg;
    $("ga-ord-cx-msg").textContent = msg ?? "";
    if (msg) box.focus();
  }
  open.addEventListener("click", () => { error(null); dlg.showModal(); focusHeading($("ga-ord-cx-dh")); });
  no.addEventListener("click", () => dlg.close());
  // Escape must not hide a request that is on its way.
  dlg.addEventListener("cancel", (ev) => { if (busy) ev.preventDefault(); });
  // The browser gives the focus back to the button itself. "close" arrives
  // later, so it only helps when the focus was lost, never when it has moved on.
  dlg.addEventListener("close", () => {
    const at = document.activeElement;
    if (!open.hidden && (!at || at === document.body || dlg.contains(at))) open.focus();
  });

  yes.addEventListener("click", async () => {
    if (busy) return;
    busy = true; yes.disabled = no.disabled = true; error(null);
    const key = store.get(keyName) ?? `cancel-${crypto.randomUUID()}`;
    store.set(keyName, key);
    try {
      const r = await consumerJson<{ outcome: string }>(`/v1/orders/${id}/cancel`, { method: "POST", body: { reason_code: "changed_mind" }, headers: { "Idempotency-Key": key } });
      store.del(keyName);
      await reload();
      dlg.close();
      announce(r.outcome === "cancelled" ? "Order cancelled. Your refund is on its way." : "Cancellation requested.");
      focusHeading($("ga-ord-notice"));
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError("http", 0, "error");
      // An answered request is finished; a lost reply is sent again under the same key.
      if (err.kind === "http" && err.status < 500) store.del(keyName);
      if (err.code === "cancel_refused") {
        refused = String(err.detail?.reason ?? "");
        await reload();
        dlg.close();
        announce(`Not cancelled. ${refusalText(refused)}`);
        if (!$("ga-ord-cx-refused").hidden) $("ga-ord-cx-refused").focus();
      } else error(err.kind === "offline" ? "You are offline. The order was not cancelled. Try again when you are back online." : cancelFailure(err.status, err.code));
    } finally { busy = false; yes.disabled = no.disabled = false; }
  });
  return { paint };
}
