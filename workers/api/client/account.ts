/**
 * /account/ and /account/privacy/ (REL-109 #47).
 *
 * One <main> and one h1 per state; focus moves to the h1 on every state
 * change; results go to role=status, errors to role=alert. Never loads the
 * wallet bundle (the pages set `surface: consumer`, the REL-607a #39 key). Every call goes to
 * the consumer API with credentials; no id, email or token is written to
 * the URL. Board B1: account (default, empty), privacy (default,
 * withdrawn, deleteconfirm, liveorder), code, otherdevice; B2: receipt.
 */
import { api, getSession, h, focusHeading, announce, type SessionView } from "./consumer/api";
import { resultLine } from "./consumer/result-line";
import { mountCodeEntry } from "./consumer/code-entry";
import { mountConsentList } from "./consumer/consent-receipt";
import { mountExportBlock } from "./consumer/export-block";
import { clearLocalDraft, loadDraft } from "./consumer/draft-store";
import { forgetKeepKeys } from "./consumer/keep-scope";
import { SIGNED_OUT_EVENT, signedOut } from "./lib/accountSlot";
import { describe, viewHref, type PieceSummary } from "./pieces/model";
import { turnstileAvailable, turnstileToken } from "./consumer/turnstile";
import { addPasskey, armPasskeyAutofill, listPasskeys, passkeySignInButton, promptDismissed, renderPasskeyPrompt } from "./consumer/passkeys";

const RETURN_PREFIXES = ["/make/", "/pieces/", "/orders/", "/checkout/", "/account/"];

export function safeReturnTo(raw: string | null): string | null {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return null;
  try {
    const u = new URL(raw, "https://generatedart.invalid");
    if (u.origin !== "https://generatedart.invalid") return null;
    if (!RETURN_PREFIXES.some((p) => u.pathname.startsWith(p))) return null;
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}

const main = document.querySelector<HTMLElement>("[data-ga-consumer-account]");
const page = main?.dataset.gaConsumerAccount === "privacy" ? "privacy" : "home";
const root = main?.querySelector<HTMLElement>("[data-account-root]") ?? null;
const status = main?.querySelector<HTMLElement>("[data-account-status]") ?? null;
const flags = {
  accountDelete: main?.dataset.flagAccountDelete === "true",
  orders: main?.dataset.flagOrders === "true",
  connections: main?.dataset.flagConnections === "true",
  accountExport: main?.dataset.flagAccountExport === "true",
};

function notOpen(title: string, why: string): HTMLElement {
  return h(
    "section",
    { class: "ga-notopen", "aria-label": `${title}, not open yet` },
    h("span", { class: "ga-label" }, "NOT OPEN YET"),
    h("h2", { class: "ga-h4" }, title),
    h("p", { class: "ga-meta" }, why),
  );
}

function afterSignIn(viaEmail: boolean): Promise<void> {
  // /pieces/, /pieces/proof/ and /orders/ link here with `next`; the rest use `return_to`. Same allow-list for both.
  const q = new URLSearchParams(location.search);
  const back = page === "home" ? safeReturnTo(q.get("return_to") ?? q.get("next")) : null;
  if (back) {
    location.assign(back);
    return Promise.resolve();
  }
  return render({ offerPasskey: viaEmail }).then(() => announce(status, "Signed in."));
}

/** `session`: a guest's, if there is one. It needs no bot check, so email sign-in works without a key. */
function renderSignIn(session: SessionView | null): void {
  if (!root) return;
  const closed = !session && !turnstileAvailable();
  const box = h("div", { class: "ga-signin" });
  const alt = h("div", { class: "ga-row", "data-passkey-signin": true });
  root.replaceChildren(box, alt);
  mountCodeEntry(box, {
    emailHeading: "Sign in with your email.",
    turnstile: () => turnstileToken("email_start"),
    closed,
    onVerified: () => void afterSignIn(true),
  });
  // Passkeys are optional: shown only when the API has them on and the
  // browser supports WebAuthn (REL-104 #88).
  void passkeySignInButton(() => void afterSignIn(false), status, closed).then((b) => {
    if (!b) return;
    alt.append(h("span", { class: "ga-meta" }, "Or "), b);
    void armPasskeyAutofill(() => void afterSignIn(false));
  });
}

async function signOutButton(): Promise<HTMLElement> {
  const b = h("button", { type: "button", class: "ga-btn", "data-account-signout": true }, "Sign out");
  b.addEventListener("click", async () => {
    const r = await api("POST", "/v1/session/logout");
    // 401: the session had already ended, which is what was asked for.
    if (!r.ok && r.status !== 401) {
      announce(status, "Sign out did not complete. You are still signed in. Try again.");
      status?.focus();
      return;
    }
    forgetKeepKeys();
    signedOut(); // this page and the header both redraw on the event (#49)
    announce(status, "Signed out.");
  });
  return b;
}

// Signed out here or from the header's menu: a page still showing the account goes back to sign-in.
window.addEventListener(SIGNED_OUT_EVENT, () => {
  if (status) status.textContent = "";
  if (root?.querySelector("[data-account-signout]")) renderSignIn(null);
});

async function passkeySection(): Promise<HTMLElement | null> {
  const list = await listPasskeys();
  if (list === null) return null; // passkeys off: nothing shown
  const sec = h("section", { "aria-labelledby": "acct-passkeys", "data-passkeys": true }, h("h2", { id: "acct-passkeys", class: "ga-h3" }, "Passkeys"));
  const fill = (items: typeof list) => {
    sec.querySelectorAll("[data-pk-body]").forEach((n) => n.remove());
    const body = h("div", { "data-pk-body": true });
    if (!items.length) body.append(h("p", { class: "ga-meta" }, "No passkey yet. You sign in with an emailed code."));
    else {
      const ul = h("ul", { class: "ga-list" });
      for (const p of items) {
        const rm = h("button", { type: "button", class: "ga-link-btn", "aria-label": `Remove passkey ${p.label ?? ""}`.trim() }, "Remove");
        rm.addEventListener("click", async () => {
          const r = await api<{ error?: string }>("DELETE", `/v1/auth/passkeys/${encodeURIComponent(p.id)}`);
          if (r.status === 204) {
            fill((await listPasskeys()) ?? []);
            announce(status, "Passkey removed.");
            sec.querySelector<HTMLElement>("h2")?.setAttribute("tabindex", "-1");
            sec.querySelector<HTMLElement>("h2")?.focus();
            return;
          }
          announce(status, r.data.error === "reauth_required" ? "To remove a passkey, sign out and sign in again with an emailed code, then remove it within 10 minutes." : "The passkey could not be removed. Try again.");
          status?.focus();
        });
        ul.append(h("li", {}, h("span", {}, p.label ?? "Passkey"), " ", h("span", { class: "ga-meta" }, p.backed_up ? "synced" : "this device only"), " ", rm));
      }
      body.append(ul);
    }
    const add = h("button", { type: "button", class: "ga-btn" }, "Add a passkey");
    add.addEventListener("click", async () => {
      const r = await addPasskey();
      if (r === "added") {
        fill((await listPasskeys()) ?? []);
        announce(status, "Passkey added.");
      } else if (r !== "cancelled") {
        announce(status, r === "limit" ? "You already have 10 passkeys. Remove one first." : r === "exists" ? "This device already has a passkey for your account." : "The passkey could not be added. Try again.");
        status?.focus();
      }
    });
    body.append(add);
    sec.append(body);
  };
  fill(list);
  return sec;
}

interface OrderSummary {
  id: string;
  status_label: string;
  placed_at: number;
  item: { name: string; size_label: string | null };
}
const HOME_ORDERS = 3;
const isoDate = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
const loadFailed = (what: string) => h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, `Your ${what} could not be loaded. Nothing was changed. Reload the page to try again.`);

/** The newest orders, only called with the `orders` flag on; /orders/ has the full list. */
async function ordersSection(): Promise<HTMLElement> {
  const sec = h("section", { "aria-labelledby": "acct-orders" }, h("h2", { id: "acct-orders", class: "ga-h3" }, "Orders"));
  const r = await api<{ orders?: OrderSummary[] }>("GET", "/v1/orders");
  const orders = Array.isArray(r.data.orders) ? r.data.orders : [];
  if (!r.ok && r.status !== 404) sec.append(loadFailed("orders"));
  else if (!orders.length) sec.append(h("p", { class: "ga-meta" }, "No orders yet. An order appears here once a print has been paid for."));
  else {
    const ul = h("ul", { class: "ga-list" });
    for (const o of orders.slice(0, HOME_ORDERS)) {
      const name = [o.item.name, o.item.size_label].filter(Boolean).join(" · ");
      ul.append(h("li", {}, h("a", { href: `/orders/view/?o=${encodeURIComponent(o.id)}` }, name), " ", h("span", { class: "ga-meta" }, `${o.status_label} · placed ${isoDate(o.placed_at)}`)));
    }
    sec.append(ul, h("a", { href: "/orders/" }, "All your orders"));
  }
  return sec;
}

async function renderHome(s: SessionView, offerPasskey = false): Promise<void> {
  if (!root) return;
  const pieces = await api<{ pieces?: PieceSummary[] }>("GET", "/v1/pieces");
  const list = pieces.ok && Array.isArray(pieces.data.pieces) ? pieces.data.pieces : [];
  const draft = await api<{ draft: { draft_id: string } }>("GET", "/v1/drafts/current");
  let otherDevice = false;
  if (draft.ok) otherDevice = !(await loadDraft(draft.data.draft.draft_id).catch(() => null));

  const piecesSection = h("section", { "aria-labelledby": "acct-pieces" }, h("h2", { id: "acct-pieces", class: "ga-h3" }, "Your pieces"));
  if (!pieces.ok && pieces.status !== 404) {
    piecesSection.append(loadFailed("pieces"));
  } else if (list.length === 0) {
    piecesSection.append(
      h("p", { class: "ga-meta" }, "You have not kept a piece yet. A piece appears here after you keep it."),
      h("a", { class: "ga-btn ga-btn--accent", href: "/make/" }, "Make a piece"),
    );
  } else {
    const ul = h("ul", { class: "ga-list" });
    for (const p of list) ul.append(h("li", {}, h("a", { href: viewHref(p.id) }, describe(p)), p.kept_at ? h("span", { class: "ga-meta" }, ` Kept ${isoDate(p.kept_at)}`) : null));
    piecesSection.append(ul, h("a", { href: "/pieces/" }, "All your pieces"));
  }

  const passkeys = await passkeySection();
  const parts: (HTMLElement | null)[] = [
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Your account"),
    h("p", { class: "ga-meta" }, s.email ? `Signed in as ${s.email}` : "Signed in with your email."),
    otherDevice
      ? h(
          "section",
          { class: "ga-notice ga-notice--warn", "aria-labelledby": "acct-other" },
          h("h2", { id: "acct-other", class: "ga-h4" }, "Your draft is in the other browser"),
          h(
            "ol",
            {},
            h("li", {}, "Go back to the browser or device where you started the piece."),
            h("li", {}, "Open the same tab; the draft is kept there for 30 days."),
            h("li", {}, "Keep it there. It then appears below in every browser you sign in to."),
          ),
        )
      : null,
    piecesSection,
    flags.orders
      ? await ordersSection()
      : notOpen("Orders", "Ordering a print opens with the first release. Your orders will be listed here."),
    flags.connections ? h("a", { href: "/account/connections/" }, "Connections") : notOpen("Connections", "Connecting a wearable is invite-only for now."),
    passkeys,
    h("section", { "aria-labelledby": "acct-privacy" }, h("h2", { id: "acct-privacy", class: "ga-h3" }, "Privacy"), h("p", {}, h("a", { href: "/account/privacy/" }, "Consents, receipts, clear this device and delete your account"))),
    await signOutButton(),
  ];
  root.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
  focusHeading(root);
  // Optional prompt right after an email sign-in, once per browser session,
  // only when passkeys are on and none is registered yet.
  if (offerPasskey && passkeys && !promptDismissed() && passkeys.querySelector("ul") === null) {
    const h1 = root.querySelector("h1")!;
    const slot = h("div", {});
    h1.after(slot);
    // The prompt has the one red button while it is there.
    const make = piecesSection.querySelector(".ga-btn--accent");
    make?.classList.remove("ga-btn--accent");
    renderPasskeyPrompt(slot, () => { make?.classList.add("ga-btn--accent"); focusHeading(root); }, status, () => void render());
  }
}

async function renderPrivacy(s: SessionView): Promise<void> {
  if (!root) return;
  const consents = h("div", { "data-consents": true });
  const clear = h("button", { type: "button", class: "ga-btn" }, "Clear this device");
  clear.addEventListener("click", async () => {
    await clearLocalDraft().catch(() => undefined);
    forgetKeepKeys();
    await api("DELETE", "/v1/drafts/current");
    announce(status, "This device is cleared. No draft is left in this browser.");
    status?.focus();
  });
  const exp = h("section", { "aria-labelledby": "acct-export", "data-export": true });
  if (!flags.accountExport) {
    exp.append(
      h("h2", { id: "acct-export", class: "ga-h3" }, "Export your data"),
      notOpen("Export", "A self-serve download of your data opens with REL-310. Until then, ask through the contact page and we send it within the time the privacy policy states."),
    );
  }
  const del = h("section", { "aria-labelledby": "acct-delete" }, h("h2", { id: "acct-delete", class: "ga-h3" }, "Delete your account"));
  if (!flags.accountDelete) {
    del.append(notOpen("Delete account", "Deleting the account and its email address opens with REL-309. Until then you can delete each piece and withdraw each consent here."));
  } else {
    renderDeleteIntro(del);
  }
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Privacy"),
    h("p", { class: "ga-meta" }, s.email ? `Signed in as ${s.email}` : ""),
    h("section", { "aria-labelledby": "acct-consents" }, h("h2", { id: "acct-consents", class: "ga-h3" }, "Your consents"), consents),
    h(
      "section",
      { "aria-labelledby": "acct-device" },
      h("h2", { id: "acct-device", class: "ga-h3" }, "This device"),
      h("p", { class: "ga-meta" }, "A piece you have not kept lives only in this browser. Clearing removes it here and removes the step it was at from our side."),
      clear,
    ),
    exp,
    del,
    await signOutButton(),
  );
  focusHeading(root);
  await mountConsentList(consents, status!);
  if (flags.accountExport) await mountExportBlock(exp, status);
}

const DELETED_LABELS: Record<string, string> = {
  recipes: "Your kept pieces and their recipes",
  previews: "Their previews",
  draft_masters: "Print files made for pieces that were never ordered",
  drafts: "The draft step stored on our side",
  support_requests: "What you sent to support, with its photos. While a payment dispute on an order is open, that request stays until it closes",
  sign_in_identities: "Your email address as a sign-in",
  sessions: "Every signed-in browser",
};

interface Preview {
  deleted_now: string[];
  orders: { order_ref: string; effect: string; kept: string[]; kept_until: string | null }[];
  kept_always: string[];
  tails: { backups_days: number; logs_days: number };
}

function idempotencyKey(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function renderDeleted(ref: string, tails: Preview["tails"], live: number): void {
  if (!root) return;
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Your account is deleted"),
    h("p", {}, "Your pieces, their recipes and previews, your drafts and your email address as a sign-in are gone now."),
    live > 0 ? h("p", {}, `${live === 1 ? "One order is" : `${live} orders are`} already being made and will be delivered. Its delivery details and print file are deleted after the reprint window.`) : "",
    h("p", { class: "ga-meta" }, `Backups are overwritten after ${tails.backups_days} days and server logs after ${tails.logs_days} days. A record of each consent stays under a random id that no longer points to you.`),
    h("p", { class: "ga-meta" }, `Reference: ${ref}`),
    h("a", { class: "ga-btn", href: "/" }, "Go to the home page"),
  );
  signedOut(); // the session went with the account: the header drops the member links (#49)
  focusHeading(root);
}

function renderDeleteIntro(section: HTMLElement): void {
  const open = h("button", { type: "button", class: "ga-btn" }, "Delete my account…");
  section.append(open);
  open.addEventListener("click", async () => {
    const pr = await api<Preview>("GET", "/v1/account/deletion-preview");
    if (!pr.ok) {
      announce(status, "The deletion details could not be loaded. Try again.");
      status?.focus();
      return;
    }
    const p = pr.data;
    const live = p.orders.filter((o) => o.effect === "finish_then_delete");
    const cancelled = p.orders.filter((o) => o.effect === "cancel_and_refund");
    const ack = h("input", { type: "checkbox", id: "acct-del-ack" });
    const confirm = h("button", { type: "button", class: "ga-btn ga-btn--danger", disabled: true, "aria-describedby": "acct-del-why" }, "Delete my account");
    const cancel = h("button", { type: "button", class: "ga-btn" }, "Cancel");
    const reauth = h("div", { "data-reauth": true });
    const box = h(
      "div",
      { class: "ga-confirm", role: "group", "aria-labelledby": "acct-del-h", "data-variant": live.length ? "liveorder" : "default" },
      h("h3", { id: "acct-del-h", class: "ga-h4", tabindex: "-1" }, "Delete your account?"),
      h("h4", { class: "ga-label" }, "Deleted at once"),
      h("ul", {}, ...p.deleted_now.map((k) => h("li", {}, DELETED_LABELS[k] ?? k))),
      cancelled.length ? h("p", {}, `${cancelled.length === 1 ? "An order that has not gone to production is" : `${cancelled.length} orders that have not gone to production are`} cancelled and refunded.`) : null,
      live.length
        ? h(
            "div",
            { class: "ga-notice ga-notice--warn" },
            h("h4", { class: "ga-label" }, "Already being made"),
            h(
              "p",
              {},
              `${live.map((o) => o.order_ref).join(", ")} ${live.length === 1 ? "is" : "are"} in production, so ${live.length === 1 ? "it" : "they"} will be finished and delivered. Kept until the reprint window ends: the order record, the print file, the delivery contact and the email for that order. After deletion you can still follow it with the order number and your email.`,
            ),
          )
        : null,
      h("h4", { class: "ga-label" }, "Still kept afterwards"),
      h(
        "ul",
        {},
        h("li", {}, "Order and tax records for the period the law requires, without the artwork or anything it was made from"),
        h("li", {}, "A record of each consent given and withdrawn, under a random id that no longer points to you"),
        h("li", {}, `Server logs for ${p.tails.logs_days} days and backups for ${p.tails.backups_days} days, after which they are overwritten`),
      ),
      h("p", {}, ack, " ", h("label", { for: "acct-del-ack" }, "I understand that this cannot be undone.")),
      h("p", { id: "acct-del-why", class: "ga-meta" }, "Tick the box to enable deletion."),
      reauth,
      h("div", { class: "ga-row" }, confirm, cancel),
    );
    ack.addEventListener("change", () => (ack.checked ? confirm.removeAttribute("disabled") : confirm.setAttribute("disabled", "")));
    cancel.addEventListener("click", () => {
      box.remove();
      open.hidden = false;
      open.focus();
    });
    const key = idempotencyKey();
    const fail = (text: string) => {
      box.querySelector("[data-del-alert]")?.remove();
      const a = h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1", "data-del-alert": true }, text);
      box.insertBefore(a, box.querySelector(".ga-row"));
      a.focus();
    };
    const attempt = async (): Promise<void> => {
      const r = await api<{ deletion_ref?: string; state?: string; error?: string }>("DELETE", "/v1/account", { confirm: "DELETE", idempotency_key: key });
      if (r.status === 202 && r.data.deletion_ref) {
        await clearLocalDraft().catch(() => undefined);
        forgetKeepKeys();
        renderDeleted(r.data.deletion_ref, p.tails, live.length);
        return;
      }
      if (r.status === 403 && r.data.error === "reauth_required") {
        mountCodeEntry(reauth, {
          headingLevel: "h2",
          emailHeading: "Confirm it is you: we send a code to your email.",
          onVerified: () => {
            reauth.replaceChildren();
            void attempt();
          },
        });
        reauth.querySelector<HTMLElement>("h2")?.focus();
        return;
      }
      if (r.status === 409) return fail("Deletion is already in progress for this account.");
      if (r.status === 404) return fail("Deleting an account is not open yet.");
      fail("The account could not be deleted. Try again.");
    };
    confirm.addEventListener("click", () => void attempt());
    open.hidden = true;
    section.append(box);
    box.querySelector<HTMLElement>("h3")!.focus();
  });
}

async function render(opts: { offerPasskey?: boolean } = {}): Promise<void> {
  let s = await getSession();
  if (!s && !turnstileAvailable()) {
    // The form would say that email sign-in is not available, so make sure that there is no session and not just a failed read.
    const r = await api<SessionView>("GET", "/v1/session");
    if (r.ok) s = r.data;
    else if (r.status !== 401 && r.data.error !== "consumer_unconfigured") {
      root?.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, page === "privacy" ? "Privacy" : "Your account"), loadFailed("account"));
      if (root) focusHeading(root);
      return;
    }
  }
  if (!s || s.account.kind !== "member") {
    renderSignIn(s);
    return;
  }
  if (page === "privacy") await renderPrivacy(s);
  else await renderHome(s, opts.offerPasskey === true);
}

resultLine(main, status);
if (root) void render();
