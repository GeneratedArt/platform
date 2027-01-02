/**
 * Header account slot (REL-107, #49). One pure function decides what the
 * slot shows from the page's section and the two independent sessions; the
 * DOM side only renders that answer.
 *
 *   section   from <header data-ga-section> (set at build time in nav.html)
 *   consumer  GET /v1/session (cookie __Host-ga_c), read on consumer and
 *             shared pages only
 *   maker     GET /v1/me (cookie ga_session), read on maker and shared pages
 *             only, never on consumer pages
 *
 * Contract: docs/contracts/consumer-identity-consent.md §3 (#49 comment).
 * Nothing is cached in browser storage, so a sign-out elsewhere cannot leave
 * stale member links. The email is never put in a URL or an attribute.
 */
import { dropSessionRead, sessionRead } from "./sessionRead";

export type Section = "consumer" | "maker" | "shared";
export type ConsumerState = "none" | "guest" | "member";
export type MakerState = { handle: string } | null;

export interface Link { label: string; href: string }
export type SlotState =
  | { kind: "sign-in"; link: Link }
  | { kind: "member"; links: Link[]; account: Link }
  | { kind: "maker"; handle: string; link: Link };

export const ACCOUNT_PATH = "/account/";
export const CONNECT_PATH = "/connect/";

/** The parameter /account/ reads after sign-in (S06 contract §3; safeReturnTo in client/account.ts). */
export const RETURN_PARAM = "return_to";
const DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where sign-in returns to: the current pathname only, with no query and no fragment, so an
 * order number or any other value never travels. One exception: on /make/ the random draft id
 * (`?d=`, REL-102 #42) and the step fragment (`#step-N`) are kept, so the guest's draft is
 * restored after sign-in. Neither carries anything about the person or their data.
 */
export function nextParam(href: string): string {
  const raw = href || "/";
  const p = raw.split(/[?#]/)[0] || "/";
  if (!p.startsWith("/") || p.startsWith("//")) return "/";
  if (p !== "/make/") return p;
  const q = /\?([^#]*)/.exec(raw)?.[1] ?? "";
  const d = new URLSearchParams(q).get("d");
  const step = /#(step-[1-5])$/.exec(raw)?.[1];
  return p + (d && DRAFT_ID.test(d) ? `?d=${d.toLowerCase()}` : "") + (step ? `#${step}` : "");
}

export function signInHref(href: string): string {
  const next = nextParam(href);
  return next === "/" || next === ACCOUNT_PATH ? ACCOUNT_PATH : `${ACCOUNT_PATH}?${RETURN_PARAM}=${encodeURIComponent(next)}`;
}

export function accountSlotState(
  { section, consumer, maker, pathname = "/" }: { section: Section; consumer: ConsumerState; maker: MakerState; pathname?: string },
): SlotState {
  const member: SlotState = {
    kind: "member",
    links: [{ label: "Your pieces", href: "/pieces/" }, { label: "Orders", href: "/orders/" }],
    account: { label: "Account", href: ACCOUNT_PATH },
  };
  const signIn: SlotState = { kind: "sign-in", link: { label: "Account", href: signInHref(pathname) } };
  if (section === "consumer") return consumer === "member" ? member : signIn;
  if (section === "maker") {
    return maker ? { kind: "maker", handle: maker.handle, link: { label: "Overview →", href: "/dashboard/" } }
      : { kind: "sign-in", link: { label: "Artist sign-in", href: CONNECT_PATH } };
  }
  if (consumer === "member") return member;
  if (maker) return { kind: "maker", handle: maker.handle, link: { label: "Overview →", href: "/dashboard/" } };
  return signIn;
}

export async function readConsumer(api: string): Promise<ConsumerState> {
  if (!api) return "none";
  try {
    // One read per page load, shared with /make/'s draft (lib/sessionRead.ts).
    const r = await sessionRead(api);
    if (r.status !== 200 || !r.body) return "none";
    const j = r.body as { account?: { kind?: string } };
    return j.account?.kind === "member" ? "member" : j.account?.kind === "guest" ? "guest" : "none";
  } catch { return "none"; }
}

export async function readMaker(api: string): Promise<MakerState> {
  if (!api) return null;
  try {
    const r = await fetch(`${api}/v1/me`, { credentials: "include" });
    if (!r.ok) return null;
    const j = (await r.json()) as { user?: { handle?: string } };
    return j.user?.handle ? { handle: j.user.handle } : null;
  } catch { return null; }
}

function link(l: Link, cls = ""): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = l.href; a.textContent = l.label;
  if (cls) a.className = cls;
  if (location.pathname.startsWith(l.href)) a.setAttribute("aria-current", "page");
  return a;
}

/** Render a state into the header slot and the drawer's member area. */
export function renderSlot(state: SlotState, onSignOut?: () => void): void {
  const slot = document.querySelector<HTMLElement>("[data-ga-account]");
  const headerLinks = document.querySelector<HTMLElement>("[data-ga-member]");
  const drawerLinks = document.querySelector<HTMLElement>("[data-ga-member-drawer]");
  if (!slot) return;
  headerLinks?.replaceChildren(); drawerLinks?.replaceChildren();
  if (headerLinks) headerLinks.hidden = true;
  if (drawerLinks) drawerLinks.hidden = true;
  delete document.body.dataset.gaSignedIn;

  if (state.kind === "sign-in") {
    const a = link(state.link, "ga-btn ga-btn--sm");
    a.setAttribute("data-ga-account", "");
    // /make/ changes its address as the draft is saved (?d=, #step-N), so the return path is
    // read again at the moment of the click. The artists' sign-in has no such path.
    if (state.link.href !== CONNECT_PATH) a.addEventListener("click", () => { a.href = signInHref(location.pathname + location.search + location.hash); });
    slot.replaceWith(a);
    return;
  }
  if (state.kind === "maker") {
    const a = document.createElement("a");
    a.className = "ga-account"; a.href = state.link.href; a.setAttribute("data-ga-account", "");
    a.innerHTML = '<span class="ga-account-dot" aria-hidden="true"></span><span class="ga-account-handle"></span><span class="ga-label"></span>';
    a.querySelector(".ga-account-handle")!.textContent = "@" + state.handle;
    a.querySelector(".ga-label")!.textContent = state.link.label;
    slot.replaceWith(a);
    document.body.dataset.gaSignedIn = "maker";
    return;
  }
  // member
  const acct = link(state.account, "ga-btn ga-btn--sm");
  acct.setAttribute("data-ga-account", "");
  slot.replaceWith(acct);
  if (headerLinks) { headerLinks.append(...state.links.map((l) => link(l))); headerLinks.hidden = false; }
  if (drawerLinks) {
    drawerLinks.append(...state.links.map((l) => link(l)), link(state.account));
    if (onSignOut) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ga-drawer-btn"; b.textContent = "Sign out";
      b.addEventListener("click", onSignOut);
      drawerLinks.append(b);
    }
    drawerLinks.hidden = false;
  }
  document.body.dataset.gaSignedIn = "member";
}

/** Fired on window when the consumer session ends outside the header (e.g. /account/'s own Sign out). */
export const SIGNED_OUT_EVENT = "ga:signed-out";
/**
 * Tells the page the consumer session has ended: the shared page-load read is dropped and the header
 * redraws signed out. A page that signs out with its own control (client/account.ts) calls this after
 * its POST /v1/session/logout succeeds (#49).
 */
export function signedOut(): void {
  dropSessionRead();
  window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
}

/** Fired on window when a consumer signs in on the page (email code or passkey). */
export const SIGNED_IN_EVENT = "ga:signed-in";
/** The page-load read is out of date and the header redraws with the member links. */
export function signedIn(): void {
  dropSessionRead();
  window.dispatchEvent(new Event(SIGNED_IN_EVENT));
}

/** POST /v1/session/logout (contract §3); 204 then the signed-out header. */
export async function signOutConsumer(api: string): Promise<boolean> {
  try {
    dropSessionRead();
    const r = await fetch(`${api}/v1/session/logout`, { method: "POST", credentials: "include" });
    return r.ok;
  } catch { return false; }
}
