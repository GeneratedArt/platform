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
import { api, getSession, h, focusHeading, announce } from "./consumer/api";
import { resultLine } from "./consumer/result-line";
import { consumerFetch } from "./lib/consumerApi";
import { leavingNotice } from "./connect/leaving";
import { connectStatement } from "./connect/statement";
import { startUrl } from "./connect/flow";
import { describe, viewHref } from "./pieces/model";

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
  scopes?: { key: string; label: string }[];
  connection: ConnectionView;
  /** The kept pieces a disconnect acts on, newest few by name; `earlier`: how many are older than the previous disconnect. Absent from an older server: then nothing is said about them. */
  pieces?: { count: number; earlier: number; deletes_later?: boolean; latest: { id: string; style_id: string; kept_at: number | null; preview_url: string }[] } | null;
}
export interface DisconnectResult {
  provider: string;
  provider_revoked: boolean;
  provider_action: null | "manual";
  choice_applied: "keep" | "delete" | null;
  overridden: boolean;
  pieces: { deleted: number; deferred_live_order: number; kept: number; failed: number };
  /** The server's daily job deletes what could not go now. False or absent: nothing does, so the visitor has to. */
  deletes_later?: boolean;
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

/** Why access ended, as far as the row says it, and what that means for another window. */
export function endedText(c: ConnectionView): string {
  const why =
    c.revoke_reason === "consent_withdrawn" ? "You withdrew your consent to make an artwork, so this connection has ended."
    : c.revoke_reason === "after_import" ? "This connection was for one window. It ended when your import finished or you left the page."
    : "This connection has ended.";
  return `${why} Another window needs a new connection.`;
}

/** "2 pieces you kept from a connected wearable": a piece does not record which provider it came from. */
const keptPieces = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"} you kept from a connected wearable`;
/** The count starts at the previous disconnect; this is said only when older pieces exist, as otherwise it is all of them. */
const since = (p: ProviderView) => (p.pieces?.earlier ? ` since you last disconnected ${providerName(p.key)}` : "");
function earlierNote(p: ProviderView): HTMLElement[] {
  const n = p.pieces?.earlier;
  return n ? [h("p", { class: "ga-meta", "data-earlier-pieces": String(n) }, `${n} older ${n === 1 ? "piece" : "pieces"}, from before an earlier disconnect, ${n === 1 ? "is" : "are"} not part of this. You find ${n === 1 ? "it" : "them"} in `, h("a", { href: "/pieces/" }, "Your pieces"), ".")] : [];
}

/** `ended`: access was over before the choice, so the answer is about the pieces only. */
export function resultText(name: string, r: DisconnectResult, ended = false): string {
  const parts: string[] = ended ? ["Your choice is recorded."] : [r.already_disconnected ? `${name} was already disconnected.` : `${name} is disconnected.`];
  if (r.choice_applied === "delete") {
    parts.push(r.pieces.deleted === 1 ? "1 piece made from it was deleted." : `${r.pieces.deleted} pieces made from it were deleted.`);
    // Who deletes these later: the daily job where it runs. Where it does not, no promise that they stay: it may be switched on.
    const { failed, deferred_live_order: waiting } = r.pieces, them = (n: number) => (n === 1 ? "it" : "them");
    if (failed) parts.push(`${failed} could not be deleted. ${r.deletes_later ? `We try again every day. You can also delete ${them(failed)} in Your pieces.` : `If you still see ${them(failed)} in Your pieces, delete ${them(failed)} there.`}`);
    if (waiting) parts.push(`${waiting} ${waiting === 1 ? "was" : "were"} not deleted${r.deletes_later ? " yet" : ""}, because an order still needs ${them(waiting)}. ${r.deletes_later ? `We delete ${them(waiting)} once that is done.` : `You find ${them(waiting)} in Your pieces, and can delete ${them(waiting)} there once that is done.`}`);
  } else if (r.choice_applied === "keep" && r.pieces.kept) {
    parts.push(r.pieces.kept === 1 ? "1 piece made from it is kept." : `${r.pieces.kept} pieces made from it are kept.`);
  }
  if (r.overridden) parts.push(`${name}'s terms require deleting them, so they were deleted.`);
  // "manual" covers both a grant we no longer held and a revoke the provider refused or did not
  // answer, so the words must be true in both cases and give the one step that is left.
  if (r.provider_action === "manual" && !ended) parts.push(`${name} did not confirm that our access ended. If GeneratedArt still appears in ${name}'s connected apps, remove it there.`);
  return parts.join(" ");
}

function manualNote(name: string): HTMLElement {
  // Owner decision pending (#73): the wording and link for removing access in the provider account.
  return h("p", { class: "ga-meta" }, `To remove GeneratedArt from your ${name} account as well, use ${name}'s own settings for connected apps.`);
}

function dateOf(t: number): string {
  return new Date(t * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

let dialogSeq = 0;

/** How many pieces the choice is about, and which: the newest few with their pictures, the rest as a number. */
function pieceList(view: ProviderView): HTMLElement[] {
  const p = view.pieces;
  if (!p) return [];
  if (!p.count) return [h("p", { "data-piece-count": "0" }, `You have no pieces from a connected wearable${since(view)}, so there is nothing to choose.`), ...earlierNote(view)];
  const more = p.count - p.latest.length;
  return [
    h("p", { "data-piece-count": String(p.count) }, `This is about ${keptPieces(p.count)}${since(view)}:`),
    h("ul", { class: "ga-acct-newest", "data-piece-list": "" }, ...p.latest.map((x) => {
      const frame = h("span", { class: "ga-acct-art" });
      void consumerFetch(x.preview_url)
        .then(async (res) => frame.append(h("img", { src: URL.createObjectURL(await res.blob()), alt: "" })))
        .catch(() => frame.append(h("span", { class: "ga-meta" }, "No preview")));
      return h("li", {}, frame, h("div", {}, h("a", { href: viewHref(x.id) }, describe(x)), x.kept_at ? h("p", { class: "ga-meta" }, `Kept on ${dateOf(x.kept_at)}`) : null));
    })),
    ...(more > 0 ? [h("p", {}, `And ${more} more in `, h("a", { href: "/pieces/" }, "Your pieces"), ".")] : []),
    ...earlierNote(view),
  ];
}
/** What deleting does to an order (account/orderParticipant.ts, connect/disconnect.ts step 3). */
const ordersNote = (later?: boolean) => `If a piece is in an order: an unpaid order is cancelled. A paid order goes on, and we keep the print file it needs. If a payment is in progress or the print file is not ready, the piece ${later ? "stays in Your pieces for now, and we delete it once that is done." : "is not deleted now. You can delete it in Your pieces once that is done."}`;

/** The keep-or-delete dialog, inline under the row. Resolves with the choice, or null on cancel. */
function choiceDialog(host: HTMLElement, p: ProviderView, ended: boolean, onConfirm: (choice: "keep" | "delete" | null) => void, onCancel: () => void): HTMLElement {
  const name = providerName(p.key);
  const id = `ga-dc-${++dialogSeq}`;
  const box = h("section", { class: "ga-confirm gk-box", role: "group", "aria-labelledby": `${id}-h`, "data-disconnect-dialog": p.key });
  const heading = h("h3", { class: "ga-h4", id: `${id}-h`, tabindex: "-1" }, ended ? "Keep or delete your pieces" : `Disconnect ${name}`);
  const confirm = h("button", { type: "button", class: "ga-btn ga-btn--accent", "data-confirm": "" }, ended ? "Save this choice" : "Disconnect");
  const cancel = h("button", { type: "button", class: "ga-btn", "data-cancel": "" }, "Cancel");
  // No piece to ask about: the server still wants an answer, and "keep" can never delete one kept meanwhile.
  const none = p.pieces?.count === 0, one = p.pieces?.count === 1, them = one ? "it" : "them";
  let choice: "keep" | "delete" | null = none ? "keep" : null;
  box.append(heading, ...pieceList(p));

  if (none) {
    // Nothing to choose and nothing a provider's terms could delete.
  } else if (p.delete_pieces_on_disconnect) {
    box.append(h("p", { "data-forced-statement": "" }, `${name}'s terms require us to delete the pieces made from its data when you disconnect. They will be deleted.`), h("p", { class: "ga-meta" }, ordersNote(p.pieces?.deletes_later)));
  } else {
    const reason = h("p", { class: "ga-meta", id: `${id}-why`, "data-confirm-reason": "" }, `Choose whether to keep or delete ${them} first.`);
    const radio = (value: "keep" | "delete", label: string, hint: string) => {
      const input = h("input", { type: "radio", name: `${id}-pieces`, value, id: `${id}-${value}`, "aria-describedby": `${id}-${value}-hint` }) as HTMLInputElement;
      input.addEventListener("change", () => {
        choice = value;
        confirm.removeAttribute("disabled");
        confirm.removeAttribute("aria-describedby");
        reason.textContent = "";
      });
      return h("div", { class: "ga-radio" }, input, h("label", { for: `${id}-${value}` }, label), h("p", { class: "ga-meta", id: `${id}-${value}-hint` }, hint));
    };
    box.append(
      h(
        "fieldset",
        {},
        h("legend", {}, p.pieces ? `What should happen to ${one ? "this piece" : "these pieces"}?` : "What should happen to the pieces you kept from a connected wearable?"),
        radio("keep", `Keep ${them}`, `${one ? "It stays" : "They stay"} in Your pieces. Nothing more is read from your wearable.`),
        radio("delete", `Delete ${them}`, `${one ? "The" : "Each"} piece, its recipe and its preview are deleted for good. ${ordersNote(p.pieces?.deletes_later)}`),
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
  box.append(h("div", { class: "ga-row" }, confirm, cancel));
  host.append(box);
  heading.focus();
  return box;
}

export interface MountOptions {
  root: HTMLElement;
  status: HTMLElement | null;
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
    const list = h("ul", { class: "ga-list gk-conns", "data-connections": "" });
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
    const li = h("li", { class: "gk-conn", "data-provider": p.key });
    const kind = rowKind(p.connection);
    li.dataset.kind = kind;
    li.append(h("h2", { class: "ga-h4" }, name));
    const ended = kind === "ended_choose";
    /** Opens `box` in place of the button that asked for it: one box, and one red button, at a time. */
    const opens = (b: HTMLElement, box: (close: () => void) => void) => {
      b.addEventListener("click", () => {
        root.querySelector<HTMLElement>(".gk-box [data-cancel]")?.click();
        const next = root.querySelector("[data-continue-make]");
        next?.classList.remove("ga-btn--accent");
        b.setAttribute("hidden", "");
        box(() => {
          li.querySelector(".gk-box")?.remove();
          next?.classList.add("ga-btn--accent");
          b.removeAttribute("hidden");
          b.focus();
        });
      });
      return b;
    };
    const disconnectBtn = () =>
      opens(h("button", { type: "button", class: "ga-btn", "data-disconnect": "" }, ended ? "Keep or delete these pieces" : "Disconnect"), (close) => {
        choiceDialog(
          li,
          p,
          ended,
          async (choice) => {
            const res = await api<DisconnectResult>("DELETE", `/v1/connect/${encodeURIComponent(p.key)}`, choice ? { reason: "user_disconnect", pieces: choice } : { reason: "user_disconnect" });
            if (!res.ok) {
              await render(ended ? "Your choice could not be saved. Try again in a moment." : `${name} could not be disconnected. Try again in a moment.`);
              return;
            }
            await render(resultText(name, res.data, ended));
          },
          close,
        );
      });
    const canConnect = p.configured && (p.access === "open" || p.invited);
    /** Every way out to the provider goes through the leaving notice, as on /make/. */
    const reconnect = (label: string) =>
      canConnect
        ? opens(h("button", { type: "button", class: "ga-btn", "data-reconnect": "" }, label), (close) => {
            const n = leavingNotice(p, connectStatement(document), "Google sends you back to this page. Choose Continue in Make there.");
            const id = `ga-dc-${++dialogSeq}`;
            const title = h("h3", { class: "ga-h4", id, tabindex: "-1" }, n.heading);
            const stay = h("button", { type: "button", class: "ga-btn", "data-cancel": "" }, "Stay here");
            stay.addEventListener("click", close);
            const go = h("a", { class: "ga-btn ga-btn--accent", href: startUrl(p.key, "connections"), "data-leaving-continue": "" }, `Continue to ${n.place}`);
            li.append(h("section", { class: "ga-confirm gk-box", role: "group", "aria-labelledby": id, "data-leaving": p.key }, h("div", { class: "gk-cols" }, h("div", {}, title, ...n.body, h("div", { class: "ga-row" }, go, stay), n.hint), n.aside)));
            title.focus();
          })
        : null;
    const link = (href: string, text: string) => h("a", { class: "ga-btn", href }, text);

    switch (kind) {
      case "connected":
        li.append(h("p", {}, "Connected for this import. Access ends on its own within the hour."), disconnectBtn());
        break;
      case "pending":
        li.append(h("p", {}, "Waiting for you to finish at the provider."));
        break;
      case "ended_choose":
        li.append(
          h("p", { "data-ended": p.connection.revoke_reason ?? "" }, endedText(p.connection)),
          ...(p.pieces ? [h("p", {}, p.pieces.count ? `You have ${keptPieces(p.pieces.count)}${since(p)}. ${p.pieces.count === 1 ? "It stays" : "They stay"} in Your pieces unless you delete ${p.pieces.count === 1 ? "it" : "them"}.` : `You have no pieces from a connected wearable${since(p)}.`), ...earlierNote(p)] : []),
          h("div", { class: "ga-row" }, link("/make/", "Make a piece"), link("/pieces/", "Your pieces"), p.pieces?.count === 0 ? null : disconnectBtn()),
        );
        break;
      case "lost_access": {
        li.append(h("p", {}, `${name} no longer accepts our access. No piece was deleted.`));
        const a = reconnect("Reconnect");
        if (a) li.append(a);
        break;
      }
      case "disconnected": {
        const left = p.connection.pieces_choice === "delete" ? (p.pieces?.count ?? 0) : 0;
        const choice = p.connection.pieces_choice === "keep" && p.pieces?.count === 0 ? "" : left ? `Not every piece could be deleted: ${left} ${left === 1 ? "is" : "are"} still in Your pieces.${p.pieces?.deletes_later ? " We try again every day." : ""}` : p.connection.pieces_choice === "delete" ? "Pieces made from it were deleted." : "Pieces made from it are kept.";
        li.append(h("p", {}, `Disconnected on ${dateOf(p.connection.disconnected_at!)}. ${choice}`.trim()), ...(p.connection.pieces_choice === "delete" ? earlierNote(p) : []), manualNote(name));
        const a = reconnect("Connect again");
        li.append(h("div", { class: "ga-row" }, a, left ? link("/pieces/", "Your pieces") : null));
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
  if (root) void mountConnections({ root, status });
}
