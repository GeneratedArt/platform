/**
 * /account/connections/ (REL-207 #73), board B2: connected, reconnect, disconnect, disconnected.
 *
 * One <main>, one h1. The keep-or-delete dialog has no preselected option and its confirm
 * button stays disabled, with the reason written beside it, until one is chosen. When the
 * provider requires deletion the choice is replaced by a statement. After confirming, focus
 * moves to the page heading and the result is announced in role=status.
 *
 * This page never holds a provider token (the one-shot token lives only in the /make/ flow),
 * so a disconnect from here cannot revoke at the provider: the page says what to do instead.
 * Nothing about the connection is written to the URL, storage or analytics from here.
 */
import { api, apiBase, getSession, h, focusHeading, announce } from "./consumer/api";
import { resultLine } from "./consumer/result-line";

export interface ConnectionView {
  state: "none" | "pending" | "live" | "ended" | "disconnected";
  attempt_id: string | null;
  revoke_reason: string | null;
  disconnected_at: number | null;
  pieces_choice: "keep" | "delete" | null;
}
export interface ProviderView {
  key: string;
  configured: boolean;
  access: "invite_only" | "open";
  invited: boolean;
  delete_pieces_on_disconnect: boolean;
  connection: ConnectionView;
}
export interface DisconnectResult {
  provider: string;
  provider_revoked: boolean;
  provider_action: null | "manual";
  choice_applied: "keep" | "delete" | null;
  overridden: boolean;
  pieces: { deleted: number; deferred_live_order: number; kept: number; failed: number };
  already_disconnected: boolean;
}

const NAMES: Record<string, string> = { google_health: "Google Health", mock: "Mock provider (synthetic data)" };
export const providerName = (key: string) => NAMES[key] ?? key;

/** What the row means for the visitor; the page renders exactly one of these per provider. */
export type RowKind = "not_connected" | "pending" | "connected" | "ended_choose" | "lost_access" | "disconnected";
export function rowKind(c: ConnectionView): RowKind {
  if (c.state === "live") return "connected";
  if (c.state === "pending") return "pending";
  if (c.state === "ended") return "ended_choose";
  if (c.state === "disconnected") {
    if (c.disconnected_at) return "disconnected";
    if (c.revoke_reason === "provider_401") return "lost_access";
    return "ended_choose";
  }
  return "not_connected";
}

export function resultText(name: string, r: DisconnectResult): string {
  const parts: string[] = [r.already_disconnected ? `${name} was already disconnected.` : `${name} is disconnected.`];
  if (r.choice_applied === "delete") {
    parts.push(r.pieces.deleted === 1 ? "1 piece made from it was deleted." : `${r.pieces.deleted} pieces made from it were deleted.`);
    if (r.pieces.failed) parts.push(`${r.pieces.failed} could not be deleted yet; disconnect again to finish.`);
    if (r.pieces.deferred_live_order) parts.push(`${r.pieces.deferred_live_order} with an order in progress will be deleted after the order closes.`);
  } else if (r.choice_applied === "keep") {
    parts.push(r.pieces.kept === 1 ? "1 piece made from it is kept." : `${r.pieces.kept} pieces made from it are kept.`);
  }
  if (r.overridden) parts.push(`${name}'s terms require deleting them, so they were deleted.`);
  // "manual" covers both a grant we no longer held and a revoke the provider refused or did not
  // answer, so the words must be true in both cases and give the one step that is left.
  if (r.provider_action === "manual") parts.push(`${name} did not confirm that our access ended. If GeneratedArt still appears in ${name}'s connected apps, remove it there.`);
  return parts.join(" ");
}

function startUrl(base: string, key: string): string {
  return `${base}/v1/connect/${encodeURIComponent(key)}/start?return=connections`;
}

function manualNote(name: string): HTMLElement {
  // Owner decision pending (#73): the wording and link for removing access in the provider account.
  return h("p", { class: "ga-meta" }, `To remove GeneratedArt from your ${name} account as well, use ${name}'s own settings for connected apps.`);
}

function dateOf(t: number): string {
  return new Date(t * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

let dialogSeq = 0;

/** The keep-or-delete dialog, inline under the row. Resolves with the choice, or null on cancel. */
function choiceDialog(host: HTMLElement, p: ProviderView, onConfirm: (choice: "keep" | "delete" | null) => void, onCancel: () => void): HTMLElement {
  const name = providerName(p.key);
  const id = `ga-dc-${++dialogSeq}`;
  const box = h("section", { class: "ga-dialog", role: "group", "aria-labelledby": `${id}-h`, "data-disconnect-dialog": p.key });
  const heading = h("h3", { class: "ga-h4", id: `${id}-h`, tabindex: "-1" }, `Disconnect ${name}`);
  const confirm = h("button", { type: "button", class: "ga-btn ga-btn--accent", "data-confirm": "" }, "Disconnect");
  const cancel = h("button", { type: "button", class: "ga-btn", "data-cancel": "" }, "Cancel");
  let choice: "keep" | "delete" | null = null;
  box.append(heading);

  if (p.delete_pieces_on_disconnect) {
    box.append(h("p", { "data-forced-statement": "" }, `${name}'s terms require us to delete the pieces made from its data when you disconnect. They will be deleted.`));
  } else {
    const reason = h("p", { class: "ga-meta", id: `${id}-why`, "data-confirm-reason": "" }, "Choose whether to keep or delete your pieces first.");
    const radio = (value: "keep" | "delete", label: string, hint: string) => {
      const input = h("input", { type: "radio", name: `${id}-pieces`, value, id: `${id}-${value}` }) as HTMLInputElement;
      input.addEventListener("change", () => {
        choice = value;
        confirm.removeAttribute("disabled");
        confirm.removeAttribute("aria-describedby");
        reason.textContent = "";
      });
      return h("div", { class: "ga-radio" }, input, h("label", { for: `${id}-${value}` }, label), h("p", { class: "ga-meta" }, hint));
    };
    box.append(
      h(
        "fieldset",
        {},
        h("legend", {}, `What should happen to the pieces you made from ${name}?`),
        radio("keep", "Keep my pieces", "They stay in your account. Nothing more is read from your wearable."),
        radio("delete", "Delete my pieces", "Each piece, its recipe and its preview are deleted for good."),
      ),
      reason,
    );
    confirm.setAttribute("disabled", "");
    confirm.setAttribute("aria-describedby", `${id}-why`);
  }
  confirm.addEventListener("click", () => {
    if (!p.delete_pieces_on_disconnect && !choice) return;
    confirm.setAttribute("disabled", "");
    onConfirm(p.delete_pieces_on_disconnect ? null : choice);
  });
  cancel.addEventListener("click", onCancel);
  box.append(h("div", { class: "ga-actions" }, confirm, cancel));
  host.append(box);
  heading.focus();
  return box;
}

export interface MountOptions {
  root: HTMLElement;
  status: HTMLElement | null;
  apiBase: string;
}

export async function mountConnections(o: MountOptions): Promise<void> {
  const { root, status } = o;
  const heading = () => h("h1", { class: "ga-h1", tabindex: "-1" }, "Connections");

  const session = await getSession();
  if (!session) {
    root.replaceChildren(heading(), h("p", {}, "Sign in to see your connections. ", h("a", { href: "/account/?return_to=%2Faccount%2Fconnections%2F" }, "Sign in")));
    return;
  }

  const render = async (announceText?: string) => {
    const r = await api<{ providers: ProviderView[] }>("GET", "/v1/connect");
    const list = h("ul", { class: "ga-list", "data-connections": "" });
    const intro = h("p", { class: "ga-meta" }, "A connection reads your wearable once, for one piece, and then ends. We keep no access to your account.");
    root.replaceChildren(heading(), intro, list);
    if (!r.ok) {
      list.replaceWith(h("p", { role: "alert" }, "Your connections could not be loaded. Try again in a moment."));
    } else {
      for (const p of r.data.providers) list.append(row(p));
    }
    focusHeading(root);
    if (announceText) announce(status, announceText);
  };

  const row = (p: ProviderView): HTMLElement => {
    const name = providerName(p.key);
    const li = h("li", { class: "ga-row", "data-provider": p.key });
    const kind = rowKind(p.connection);
    li.dataset.kind = kind;
    li.append(h("h2", { class: "ga-h4" }, name));
    const disconnectBtn = () => {
      const b = h("button", { type: "button", class: "ga-btn", "data-disconnect": "" }, "Disconnect");
      b.addEventListener("click", () => {
        // One choice, and one red button, at a time.
        root.querySelector<HTMLElement>("[data-disconnect-dialog] [data-cancel]")?.click();
        const next = root.querySelector("[data-continue-make]");
        next?.classList.remove("ga-btn--accent");
        b.setAttribute("hidden", "");
        choiceDialog(
          li,
          p,
          async (choice) => {
            const res = await api<DisconnectResult>("DELETE", `/v1/connect/${encodeURIComponent(p.key)}`, choice ? { reason: "user_disconnect", pieces: choice } : { reason: "user_disconnect" });
            if (!res.ok) {
              await render(`${name} could not be disconnected. Try again in a moment.`);
              return;
            }
            await render(resultText(name, res.data));
          },
          () => {
            li.querySelector("[data-disconnect-dialog]")?.remove();
            next?.classList.add("ga-btn--accent");
            b.removeAttribute("hidden");
            b.focus();
          },
        );
      });
      return b;
    };
    const canConnect = p.configured && (p.access === "open" || p.invited);
    const reconnect = (label: string) => (canConnect ? h("a", { class: "ga-btn", href: startUrl(o.apiBase, p.key), "data-reconnect": "" }, label) : null);

    switch (kind) {
      case "connected":
        li.append(h("p", {}, "Connected for this import. Access ends on its own within the hour."), disconnectBtn());
        break;
      case "pending":
        li.append(h("p", {}, "Waiting for you to finish at the provider."));
        break;
      case "ended_choose":
        li.append(h("p", {}, "Your import is finished and our access has ended. Choose what happens to the pieces you made from it."), disconnectBtn());
        break;
      case "lost_access": {
        li.append(h("p", {}, `${name} no longer accepts our access. No piece was deleted.`));
        const a = reconnect("Reconnect");
        if (a) li.append(a);
        break;
      }
      case "disconnected": {
        const choice = p.connection.pieces_choice === "delete" ? "Pieces made from it were deleted." : "Pieces made from it are kept.";
        li.append(h("p", {}, `Disconnected on ${dateOf(p.connection.disconnected_at!)}. ${choice}`), manualNote(name));
        const a = reconnect("Connect again");
        if (a) li.append(a);
        break;
      }
      default: {
        if (!canConnect) {
          li.append(h("p", { class: "ga-meta" }, p.configured ? "Invite-only for now." : "Not available yet."));
        } else {
          li.append(h("p", {}, "Not connected."), reconnect("Connect")!);
        }
      }
    }
    return li;
  };

  const q = new URLSearchParams(location.search).get("connect");
  const back: Record<string, string> = {
    returned: "You are back from the provider. Continue in Make to read your data.",
    denied: "You did not allow access. Nothing was read.",
    error: "The connection did not work. Nothing was read.",
    expired: "The connection took too long and was stopped. Nothing was read.",
  };
  await render(q && back[q] ? back[q] : undefined);
  if (q === "returned") root.append(h("p", {}, h("a", { class: "ga-btn ga-btn--accent", href: "/make/?connect=returned", "data-continue-make": "" }, "Continue in Make")));
}

const main = typeof document !== "undefined" ? document.querySelector<HTMLElement>("[data-ga-consumer-connections]") : null;
if (main) {
  const root = main.querySelector<HTMLElement>("[data-connections-root]");
  const status = main.querySelector<HTMLElement>("[data-connections-status]");
  resultLine(main, status);
  if (root) void mountConnections({ root, status, apiBase: apiBase() });
}
