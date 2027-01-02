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
import { mountConsentList, type ConsentRow } from "./consumer/consent-receipt";
import { mountExportBlock } from "./consumer/export-block";
import { clearLocalDraft, loadDraft } from "./consumer/draft-store";
import { clearControl, clearDevice, clearedText } from "./consumer/clear-device";
import { forgetKeepKeys, signKeepIntent } from "./consumer/keep-scope";
import { SIGNED_OUT_EVENT, signedIn, signedOut } from "./lib/accountSlot";
import { consumerFetch } from "./lib/consumerApi";
import { describe, proofHref, viewHref, type PieceSummary } from "./pieces/model";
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

async function afterSignIn(viaEmail: boolean): Promise<void> {
  // /pieces/, /pieces/proof/ and /orders/ link here with `next`; the rest use `return_to`. Same allow-list for both.
  const q = new URLSearchParams(location.search);
  const back = page === "home" ? safeReturnTo(q.get("return_to") ?? q.get("next")) : null;
  if (back) {
    // The Keep that sent the visitor here is finished on /make/, for this member only.
    if (back.startsWith("/make/")) await signKeepIntent(await getSession());
    location.assign(back);
    return;
  }
  if (!viaEmail) signedIn(); // the code entry has said so itself
  await render({ offerPasskey: viaEmail });
  announce(status, "Signed in.");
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

/** One of the four cells: heading and count, then what it holds, then its ways on at the foot. */
function cell(id: string, title: string, count: string | null, body: (Node | null)[], actions: (Node | null)[] = []): HTMLElement {
  return h(
    "section",
    { class: "ga-cell ga-acct-cell", "aria-labelledby": id },
    h("div", { class: "ga-acct-head" }, h("h2", { id, class: "ga-h4" }, title), count ? h("span", { class: "ga-meta" }, count) : null),
    ...body,
    actions.some(Boolean) ? h("div", { class: "ga-row ga-acct-actions" }, ...actions) : null,
  );
}
const closedCell = (id: string, title: string, why: string) =>
  cell(id, title, null, [h("div", { class: "ga-notopen" }, h("span", { class: "ga-label" }, "NOT OPEN YET"), h("p", { class: "ga-small" }, why))]);
const button = (href: string, text: string, accent = false) => h("a", { class: `ga-btn${accent ? " ga-btn--accent" : ""}`, href }, text);
/** `more`: the answer holds the first page only, so the count is a floor. */
const counted = (n: number, more: boolean, one: string, many: string) => (more ? `more than ${n} ${many}` : `${n} ${n === 1 ? one : many}`);

/** The newest kept piece with its picture; /pieces/ has the rest. */
async function piecesCell(): Promise<HTMLElement> {
  const id = "acct-pieces", title = "Your pieces";
  const r = await api<{ pieces?: PieceSummary[]; next_cursor?: string | null }>("GET", "/v1/pieces");
  if (!r.ok && r.status !== 404) return cell(id, title, null, [loadFailed("pieces")]);
  const list = r.ok && Array.isArray(r.data.pieces) ? r.data.pieces : [];
  if (!list.length) {
    return cell(id, title, "0 pieces", [h("p", { class: "ga-small" }, "You have not kept a piece yet. A piece appears here after you keep it.")], [button("/make/", "Make a piece", true)]);
  }
  const p = list[0], text = describe(p);
  const frame = h("span", { class: "ga-acct-art" });
  void consumerFetch(p.preview_url)
    .then(async (res) => frame.append(h("img", { src: URL.createObjectURL(await res.blob()), alt: "" })))
    .catch(() => frame.append(h("span", { class: "ga-meta" }, "No preview")));
  return cell(
    id,
    title,
    counted(list.length, !!r.data.next_cursor, "piece", "pieces"),
    [
      h(
        "ul",
        { class: "ga-acct-newest" },
        h(
          "li",
          {},
          frame,
          h(
            "div",
            {},
            h("a", { href: viewHref(p.id) }, text),
            h("p", { class: "ga-meta" }, h("span", { class: "ga-pill" }, p.is_sample ? "Example" : "Kept"), p.kept_at ? ` Kept ${isoDate(p.kept_at)}` : null),
          ),
        ),
      ),
    ],
    [button("/pieces/", "Open your pieces"), flags.orders && p.orderable ? button(proofHref(p.id), "Make a print") : null],
  );
}

/** The newest orders, only read with the `orders` flag on; /orders/ has the full list. */
async function ordersCell(): Promise<HTMLElement> {
  const id = "acct-orders", title = "Orders";
  if (!flags.orders) return closedCell(id, title, "Ordering a print opens with the first release. Your orders will be listed here.");
  const r = await api<{ orders?: OrderSummary[]; next_cursor?: string | null }>("GET", "/v1/orders");
  if (!r.ok && r.status !== 404) return cell(id, title, null, [loadFailed("orders")]);
  const orders = Array.isArray(r.data.orders) ? r.data.orders : [];
  if (!orders.length) return cell(id, title, "0 orders", [h("p", { class: "ga-small" }, "No orders yet. An order appears here once a print has been paid for.")]);
  const ul = h("ul", { class: "ga-list" });
  for (const o of orders.slice(0, HOME_ORDERS)) {
    const name = [o.item.name, o.item.size_label].filter(Boolean).join(" · ");
    ul.append(h("li", {}, h("a", { href: `/orders/view/?o=${encodeURIComponent(o.id)}` }, name), " ", h("span", { class: "ga-meta" }, `${o.status_label} · placed ${isoDate(o.placed_at)}`)));
  }
  return cell(id, title, counted(orders.length, !!r.data.next_cursor, "order", "orders"), [ul], [button("/orders/", "Open your orders")]);
}

function connectionsCell(): HTMLElement {
  const id = "acct-connections", title = "Connections";
  if (!flags.connections) return closedCell(id, title, "Connecting a wearable is invite-only for now.");
  return cell(id, title, null, [h("p", { class: "ga-small" }, "The wearable accounts you have connected, and the way to disconnect each one.")], [button("/account/connections/", "Manage connections")]);
}

/** What is agreed to now; the texts, receipts and "Withdraw" are on /account/privacy/. */
async function privacyCell(): Promise<HTMLElement> {
  const id = "acct-privacy", title = "Privacy";
  const open = [button("/account/privacy/", "Privacy and consents")];
  const r = await api<{ consents?: ConsentRow[] }>("GET", "/v1/consents");
  if (!r.ok || !Array.isArray(r.data.consents)) return cell(id, title, null, [loadFailed("consents")], open);
  const rows = r.data.consents;
  if (!rows.length) return cell(id, title, "0 consents", [h("p", { class: "ga-small" }, "No consents on record yet. Each one is listed here when you give it, and can be withdrawn in one action.")], open);
  return cell(
    id,
    title,
    counted(rows.length, false, "consent", "consents"),
    [h("ul", { class: "ga-list ga-acct-consents" }, ...rows.map((c) => h("li", {}, h("span", {}, c.title ?? "A consent you gave"), h("span", { class: "ga-meta" }, c.state === "given" ? "active" : "withdrawn"))))],
    open,
  );
}

async function renderHome(s: SessionView, offerPasskey = false): Promise<void> {
  if (!root) return;
  const elsewhere = async () => {
    const draft = await api<{ draft: { draft_id: string } }>("GET", "/v1/drafts/current");
    return draft.ok && !(await loadDraft(draft.data.draft.draft_id).catch(() => null));
  };
  const [piecesSection, orders, privacy, otherDevice] = await Promise.all([piecesCell(), ordersCell(), privacyCell(), elsewhere()]);

  const passkeys = await passkeySection();
  const parts: (HTMLElement | null)[] = [
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Your account"),
    h("p", { class: "ga-lede" }, `${s.email ? `Signed in as ${s.email}` : "Signed in with your email"}. Everything you have kept or ordered is here, with your connections and your consents.`),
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
    h("div", { class: "ga-cells ga-cells--380 ga-acct-cells" }, piecesSection, orders, connectionsCell(), privacy),
    passkeys,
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
  const clear = clearControl(async () => {
    announce(status, clearedText(await clearDevice()));
    status?.focus();
  });
  const exp = h("section", { "aria-labelledby": "acct-export", "data-export": true });
  if (!flags.accountExport) {
    exp.append(
      h("h2", { id: "acct-export", class: "ga-h3" }, "Export your data"),
      notOpen("Export", "Downloading your data here is not available yet. Until then, ask for it through the contact page; a person answers."),
    );
  }
  const del = h("section", { "aria-labelledby": "acct-delete" }, h("h2", { id: "acct-delete", class: "ga-h3" }, "Delete your account"));
  if (!flags.accountDelete) {
    del.append(notOpen("Delete account", "Deleting the account and its email address here is not available yet. Until then you can delete each piece and withdraw each consent here."));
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
      h("p", { class: "ga-meta" }, "A piece you have not kept lives only in this browser, for up to 30 days. Clearing removes it here and removes the step it was at from our side."),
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
  /** Missing only while an older API answers. */
  reprint_window_days?: number | null;
}

function idempotencyKey(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Print file, address and email of a finished, paid order stay for the reprint window. */
const PRINT_DATA = "print file, delivery address and email";
function finishedOrder(o: Preview["orders"][number]): string {
  const due = o.kept_until !== null && o.kept_until <= isoDate(Date.now() / 1000);
  return `${o.order_ref}: its ${PRINT_DATA} ${due ? "are deleted with the next daily clean-up" : o.kept_until ? `stay until ${o.kept_until}, then they are deleted` : "stay for a while after the order, then they are deleted"}.`;
}

const afterWindow = (days: number | null | undefined) => (days ? `${days} days after the order is finished` : "some time after the order is finished");

function renderDeleted(ref: string, p: Preview, live: number, finished: string[]): void {
  if (!root) return;
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Your account is deleted"),
    h("p", {}, "Your pieces, their recipes and previews, your drafts and your email address as a sign-in are gone now."),
    live > 0 ? h("p", {}, `${live === 1 ? "One order is not finished yet and goes on" : `${live} orders are not finished yet and go on`} as usual. The ${PRINT_DATA} are deleted ${afterWindow(p.reprint_window_days)}.`) : "",
    finished.length ? h("ul", {}, ...finished.map((t) => h("li", {}, t))) : "",
    h("p", { class: "ga-meta" }, `Backups are overwritten after ${p.tails.backups_days} days and server logs after ${p.tails.logs_days} days. A record of each consent stays under a random id that no longer points to you.`),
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
    const finished = p.orders.filter((o) => o.effect === "already_terminal" && o.kept.includes("ordered_master")).map(finishedOrder);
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
            h("h4", { class: "ga-label" }, "Not finished yet"),
            h(
              "p",
              {},
              `${live.map((o) => o.order_ref).join(", ")} ${live.length === 1 ? "has gone to production or is still open. It goes" : "have gone to production or are still open. They go"} on as usual, also without your account. The ${PRINT_DATA} stay until ${afterWindow(p.reprint_window_days)}, then they are deleted. After deletion you can still follow it with the order number and your email.`,
            ),
          )
        : null,
      finished.length
        ? h("div", { class: "ga-notice ga-notice--warn", "data-finished-orders": true }, h("h4", { class: "ga-label" }, "Kept for a while: finished orders"), h("ul", {}, ...finished.map((t) => h("li", {}, t))))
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
        renderDeleted(r.data.deletion_ref, p, live.length, finished);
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
