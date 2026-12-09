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
import { mountCodeEntry } from "./consumer/code-entry";
import { mountConsentList } from "./consumer/consent-receipt";
import { clearLocalDraft, loadDraft } from "./consumer/draft-store";
import { turnstileToken } from "./consumer/turnstile";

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

function renderSignIn(): void {
  if (!root) return;
  const box = h("div", { class: "ga-signin" });
  root.replaceChildren(box);
  mountCodeEntry(box, {
    emailHeading: "Sign in with your email.",
    turnstile: () => turnstileToken("email_start"),
    onVerified: async () => {
      const back = page === "home" ? safeReturnTo(new URLSearchParams(location.search).get("return_to")) : null;
      if (back) {
        location.assign(back);
        return;
      }
      await render();
      announce(status, "Signed in.");
    },
  });
}

async function signOutButton(): Promise<HTMLElement> {
  const b = h("button", { type: "button", class: "ga-btn" }, "Sign out");
  b.addEventListener("click", async () => {
    await api("POST", "/v1/session/logout");
    renderSignIn();
    announce(status, "Signed out.");
  });
  return b;
}

async function renderHome(s: SessionView): Promise<void> {
  if (!root) return;
  const pieces = await api<{ pieces?: { id: string; title?: string }[] }>("GET", "/v1/pieces");
  const list = pieces.ok && Array.isArray(pieces.data.pieces) ? pieces.data.pieces : [];
  const draft = await api<{ draft: { draft_id: string } }>("GET", "/v1/drafts/current");
  let otherDevice = false;
  if (draft.ok) otherDevice = !(await loadDraft(draft.data.draft.draft_id).catch(() => null));

  const piecesSection = h("section", { "aria-labelledby": "acct-pieces" }, h("h2", { id: "acct-pieces", class: "ga-h3" }, "Your pieces"));
  if (list.length === 0) {
    piecesSection.append(
      h("p", { class: "ga-meta" }, "You have not kept a piece yet. A piece appears here after you keep it."),
      h("a", { class: "ga-btn ga-btn--ink", href: "/make/" }, "Make a piece"),
    );
  } else {
    const ul = h("ul", { class: "ga-list" });
    for (const p of list) ul.append(h("li", {}, h("a", { href: "/pieces/view/" }, p.title ?? "Kept piece")));
    piecesSection.append(ul, h("a", { href: "/pieces/" }, "All your pieces"));
  }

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
      ? h("section", { "aria-labelledby": "acct-orders" }, h("h2", { id: "acct-orders", class: "ga-h3" }, "Orders"), h("p", { class: "ga-meta" }, "No orders yet. An order appears here once a print has been paid for."))
      : notOpen("Orders", "Ordering a print opens with the first release. Your orders will be listed here."),
    flags.connections ? h("a", { href: "/account/connections/" }, "Connections") : notOpen("Connections", "Connecting a wearable is invite-only for now."),
    h("section", { "aria-labelledby": "acct-privacy" }, h("h2", { id: "acct-privacy", class: "ga-h3" }, "Privacy"), h("p", {}, h("a", { href: "/account/privacy/" }, "Consents, receipts, clear this device and delete your account"))),
    await signOutButton(),
  ];
  root.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
  focusHeading(root);
}

async function renderPrivacy(s: SessionView): Promise<void> {
  if (!root) return;
  const consents = h("div", { "data-consents": true });
  const clear = h("button", { type: "button", class: "ga-btn" }, "Clear this device");
  clear.addEventListener("click", async () => {
    await clearLocalDraft().catch(() => undefined);
    await api("DELETE", "/v1/drafts/current");
    announce(status, "This device is cleared. No draft is left in this browser.");
    status?.focus();
  });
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
    del,
    await signOutButton(),
  );
  focusHeading(root);
  await mountConsentList(consents, status!);
}

function renderDeleteIntro(section: HTMLElement): void {
  const open = h("button", { type: "button", class: "ga-btn" }, "Delete my account…");
  section.append(open);
  open.addEventListener("click", () => {
    const ack = h("input", { type: "checkbox", id: "acct-del-ack" });
    const confirm = h("button", { type: "button", class: "ga-btn ga-btn--ink", disabled: true, "aria-describedby": "acct-del-why" }, "Delete my account");
    const cancel = h("button", { type: "button", class: "ga-btn" }, "Cancel");
    const box = h(
      "div",
      { class: "ga-confirm", role: "group", "aria-labelledby": "acct-del-h" },
      h("h3", { id: "acct-del-h", class: "ga-h4", tabindex: "-1" }, "Delete your account?"),
      h("h4", { class: "ga-label" }, "Deleted at once"),
      h("ul", {}, h("li", {}, "Your kept pieces, their recipes and previews"), h("li", {}, "Your email address and sign-in"), h("li", {}, "The draft step stored on our side")),
      h("h4", { class: "ga-label" }, "Still kept afterwards"),
      h(
        "ul",
        {},
        h("li", {}, "Order and tax records for the period the law requires, without the artwork or anything it was made from"),
        h("li", {}, "A record of each consent given and withdrawn, under a random id that no longer points to you"),
        h("li", {}, "Server logs for 7 days and backups for 30 days, after which they are overwritten"),
      ),
      h("p", {}, ack, " ", h("label", { for: "acct-del-ack" }, "I understand that this cannot be undone.")),
      h("p", { id: "acct-del-why", class: "ga-meta" }, "Tick the box to enable deletion."),
      h("div", { class: "ga-row" }, confirm, cancel),
    );
    ack.addEventListener("change", () => (ack.checked ? confirm.removeAttribute("disabled") : confirm.setAttribute("disabled", "")));
    cancel.addEventListener("click", () => {
      box.remove();
      open.hidden = false;
      open.focus();
    });
    confirm.addEventListener("click", async () => {
      const r = await api<{ orders?: { number: string }[] }>("DELETE", "/v1/account");
      if (r.status === 204) {
        await clearLocalDraft().catch(() => undefined);
        sessionStorage.setItem("ga.flash", "Your account is deleted.");
        location.assign("/");
        return;
      }
      if (r.status === 409 && r.data.error === "live_order") {
        box.prepend(
          h(
            "p",
            { class: "ga-notice ga-notice--warn", role: "alert" },
            "The print is already being made, so it will be finished and delivered. Before production starts, deleting cancels an order and refunds it; this order has passed that point. After deletion you can still follow it with the order number and your email.",
          ),
        );
        box.querySelector<HTMLElement>("[role=alert]")!.focus();
        return;
      }
      box.prepend(h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, r.status === 404 || r.status === 501 ? "Deleting an account is not open yet." : "The account could not be deleted. Try again."));
      box.querySelector<HTMLElement>("[role=alert]")!.focus();
    });
    open.hidden = true;
    section.append(box);
    box.querySelector<HTMLElement>("h3")!.focus();
  });
}

async function render(): Promise<void> {
  const s = await getSession();
  if (!s || s.account.kind !== "member") {
    renderSignIn();
    return;
  }
  if (page === "privacy") await renderPrivacy(s);
  else await renderHome(s);
}

if (root) void render();
