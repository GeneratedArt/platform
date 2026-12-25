/**
 * Connect panel (REL-205 #72): the whole connect path of /make/ step 1, as one module that
 * the /make/ shell (S03) mounts into its Connect panel. Contract: docs/contracts/connect-make.md.
 *
 * States: not_open, consent (declined), invite, leaving, returning (granted, partial,
 * denied, error, expired), abandoned, data states (nodevice, empty, stale, partial,
 * timezone), reading. Each one has a single heading, one primary action and a status line.
 * Focus moves to the heading on every change. Leaving the state, focus goes back to the
 * control the shell names (Connect card or Import card).
 *
 * The provider token lives in this closure only. It is dropped once the window is read,
 * on 401, on destroy and on pagehide (with a keepalive revoke). Nothing here is written to
 * storage except ga.connect.origin, the id of the control that began the flow.
 */
import { api, apiBase } from "../consumer/api";
import { MISSING, mountPicker } from "../make/window-picker";
import type { Series } from "../make/window-types";
import { ConnectError, type BrowserAdapter, type ConnectWindow, type WindowList } from "./adapter";
import { newestDayWords, listState, timeSeriesToSeries, windowListToPicker } from "./candidates";
import {
  armPagehideRevoke,
  beginLeaving,
  clearReturnParam,
  decideEntry,
  disconnectNow,
  endAfterImport,
  exchangeToken,
  hasReturnParam,
  reportProvider401,
  takeOrigin,
  type EntryState,
  type ProviderEntry,
  type ReturnOutcome,
} from "./flow";
import { createGoogleHealthAdapter } from "./googleHealth";
import { createMockAdapter } from "./mockAdapter";
import { leavingNotice } from "./leaving";
import { connectStatement } from "./statement";

export { connectStatement };

export const PROVIDER_NAMES: Record<string, string> = {
  google_health: "Fitbit or Pixel Watch (signs in with Google)",
  mock: "Mock provider (synthetic data)",
};

export type PanelState =
  | "loading" | "no_session" | EntryState | "consent_declined" | "returning"
  | "partial" | "denied" | "error" | "expired"
  | "nodevice" | "empty" | "stale" | "windows" | "reading" | "done" | "disconnected";

export interface ConnectPanelOptions {
  /** Provider key; default: google_health when configured, else the first configured one. */
  provider?: string;
  /** Called with the read window, exactly like the import panel's onSeries. */
  onSeries: (series: Series, sourceLine: string) => void;
  /** "Import a file instead": the shell switches to its Import path and focuses its card. */
  onImportInstead: () => void;
  /** Leaving a state with "Not now", "Stay here" or "Choose another source": focus the Connect card. */
  onBackToEntry: () => void;
  /** Id stored in ga.connect.origin before leaving for the provider. */
  originId?: string;
  /** Builds the browser adapter; default: mock or Google Health from apiBase. */
  adapterFor?: (provider: string, providerApiBase: string) => BrowserAdapter;
  /** Optional: create a guest session when GET /v1/connect answers 401, then retry once. */
  ensureSession?: () => Promise<boolean>;
  /** The picker's event sink (window_selected with source_class and coverage band only). */
  emit?: (event: "window_selected", payload: { source_class: string; coverage_band: string | null }) => void;
  now?: () => number;
  locale?: string;
  deviceZone?: string;
  /** Mock data scenario (tests and local only; ignored for any other provider). */
  mockData?: string;
  /** The connect stage statement; default: the shell's data-copy-connect attribute (REL-202). */
  connectStatement?: string;
  /** Where focus goes after a return; the shell resolves the saved origin id to an element. */
  onReturnFocus?: (originId: string | null) => void;
  /** Longest wait for one provider call (list or read) before the panel offers Try again; default 30 s. */
  providerTimeoutMs?: number;
}

export interface ConnectPanel {
  state(): PanelState;
  destroy(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) e.append(typeof k === "string" ? document.createTextNode(k) : k);
  return e;
};

const SCOPE_SHORT: Record<string, string> = { sleep: "sleep", activity: "workouts", health_metrics: "heart-rate measurements", heart_rate: "heart rate" };

/** What a partial grant still allows (the issue's state table). */
export function partialWords(missing: string[]): string {
  if (missing.includes("sleep") && missing.length === 1) return "Workouts only: nights cannot be read without sleep access.";
  if (missing.includes("activity") && missing.length === 1) return "Nights only: workouts cannot be read without workout access.";
  if ((missing.includes("health_metrics") || missing.includes("heart_rate")) && missing.length === 1) return "Sleep stages only: heart rate cannot be read.";
  return "Only part of what was asked for can be read.";
}

/** Beside the agreement: what the served text says about storage, the draft and withdrawing, and what is recorded (src/consent/receipt.ts). */
function consentBrief(t: { storage?: string; retention?: string; withdraw?: string }): HTMLElement {
  const rows: [string, string | undefined][] = [
    ["Your data", t.storage],
    ["Draft", t.retention],
    ["Withdraw", t.withdraw],
    ["We record", "That you agreed: the purpose, the policy version, the time, that you confirmed your age, and a random receipt id. No measured value."],
  ];
  return el("aside", { class: "gk-aside", "data-consent-brief": "" }, el("p", { class: "ga-label" }, "Consent in brief"),
    el("dl", {}, ...rows.flatMap(([k, v]) => (v ? [el("dt", { class: "ga-meta" }, k), el("dd", {}, v)] : []))));
}

export function mountConnectPanel(root: HTMLElement, opts: ConnectPanelOptions): ConnectPanel {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const locale = opts.locale ?? "en-GB";
  const deviceZone = opts.deviceZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let current: PanelState = "loading";
  let provider: ProviderEntry | null = null;
  let token: string | null = null;
  let providerApi = "";
  let adapter: BrowserAdapter | null = null;
  let windows: WindowList | null = null;
  let disarm: (() => void) | null = null;
  let destroyed = false;
  // Set when leaving the page ended a live grant. If the page is restored from the back/forward
  // cache (Back from /account/connections/, say), the old window list must not come back.
  let revokedOnHide = false;
  const onShow = (e: PageTransitionEvent) => {
    if (!e.persisted || !revokedOnHide || destroyed) return;
    revokedOnHide = false;
    screen("expired", "The connection has ended.", ["Leaving the page ended this connection, so nothing more can be read. Connect again to choose a window."], [reconnect()]);
  };
  if (typeof addEventListener === "function") addEventListener("pageshow", onShow as EventListener);

  root.textContent = "";
  root.classList.add("gk-connect");
  const body = el("div", { class: "gk-connect-body" });
  const status = el("p", { class: "ga-sr-only", role: "status", "aria-live": "polite", "data-connect-status": "" });
  root.append(body, status);

  const name = () => PROVIDER_NAMES[provider?.key ?? ""] ?? provider?.key ?? "your wearable account";

  /**
   * A provider call that stalls (network gone, provider hanging) must not leave the panel on a
   * "Reading…" screen with nothing to press: past the limit the read is aborted and the call
   * rejects with "timeout", which lands on the same Try again screens as any other failure.
   */
  const bounded = <T,>(p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { adapter?.abort(); reject(new ConnectError("timeout")); }, opts.providerTimeoutMs ?? 30_000);
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  };

  const dropToken = () => {
    token = null;
    disarm?.();
    disarm = null;
    adapter?.abort();
  };

  /** Renders one state: heading, paragraphs, actions, then a hint; `aside` stands beside them on a wide screen. Focus goes to the heading. */
  function screen(state: PanelState, heading: string, paras: (string | Node)[], actions: HTMLElement[], announce?: string, more: { hint?: HTMLElement; aside?: HTMLElement } = {}) {
    current = state;
    root.dataset.connectState = state;
    const h = el("h3", { class: "ga-h4", tabindex: "-1", "data-connect-heading": "" }, heading);
    const parts: Node[] = [h, ...paras.map((p) => (typeof p === "string" ? el("p", {}, p) : p))];
    if (actions.length) parts.push(el("div", { class: "ga-actions gk-connect-actions" }, ...actions));
    if (more.hint) parts.push(more.hint);
    body.replaceChildren(...(more.aside ? [el("div", { class: "gk-cols" }, el("div", {}, ...parts), more.aside)] : parts));
    h.focus();
    status.textContent = "";
    const text = announce ?? heading;
    setTimeout(() => { if (!destroyed) status.textContent = text; }, 30);
  }

  /** Where every connection and its end is listed (REL-207 #73, /account/connections/). */
  const connectionsLink = () => el("p", { class: "ga-small" }, el("a", { href: "/account/connections/", "data-connect-connections": "" }, "Your connections"));
  const button = (label: string, onClick: () => void, primary = false, attr = "") => {
    const b = el("button", { type: "button", class: `ga-btn${primary ? " ga-btn--accent" : ""}`, ...(attr ? { [attr]: "" } : {}) }, label);
    b.addEventListener("click", onClick);
    return b;
  };
  const importInstead = (primary = false) => button("Import a file instead", () => { dropToken(); opts.onImportInstead(); }, primary, "data-import-instead");
  const tryAgain = () => button("Try again", () => void entry(), true, "data-try-again");

  async function loadProvider(): Promise<"ok" | "no_session" | "error"> {
    let r = await api<{ providers: ProviderEntry[] }>("GET", "/v1/connect");
    if (r.status === 401 && opts.ensureSession && (await opts.ensureSession())) r = await api<{ providers: ProviderEntry[] }>("GET", "/v1/connect");
    if (r.status === 401) return "no_session";
    if (!r.ok) return "error";
    const list = r.data.providers ?? [];
    provider =
      list.find((p) => p.key === opts.provider) ??
      (opts.provider ? null : list.find((p) => p.key === "google_health" && p.configured) ?? list.find((p) => p.configured) ?? null);
    publishAccess();
    return "ok";
  }

  /**
   * REL-213 (#87): tells the shell which access mode the server reported, so the Connect card's
   * tag can follow it. "closed" unless the provider is configured; "invite_only" unless the
   * server says "open". The shell owns the card; the panel only reports.
   */
  function publishAccess() {
    const access = !provider?.configured ? "closed" : provider.access === "open" ? "open" : "invite_only";
    if (root.dataset.connectAccess === access) return;
    root.dataset.connectAccess = access;
    root.dispatchEvent(new CustomEvent("ga:connect-access", { bubbles: true, detail: { provider: provider?.key ?? null, access } }));
  }

  async function consentGiven(): Promise<boolean> {
    const r = await api<{ consents: { purpose: string; state: string }[] }>("GET", "/v1/consents");
    return r.ok && r.data.consents.some((c) => c.purpose === "make_artwork" && c.state === "given");
  }

  async function entry(returning = false) {
    screen("loading", "Checking your connection…", [], []);
    const loaded = await loadProvider();
    if (destroyed) return;
    if (loaded === "no_session") {
      screen("no_session", "Reload to connect.", ["This page needs to start a session before it can connect. Reload the page, then choose Connect again."], [importInstead(true)]);
      return;
    }
    if (loaded === "error") {
      screen("error", "The connection could not be checked.", ["Nothing was read. Try again in a moment."], [tryAgain(), importInstead()]);
      return;
    }
    const s = decideEntry(provider, provider ? await consentGiven() : false, returning);
    if (destroyed) return;
    render(s);
  }

  function render(s: EntryState) {
    switch (s) {
      case "not_open":
        screen("not_open", "Connecting is not open yet.", ["When it opens, it will ask for read access to one window only. Today, export the window from the app as a file and import it; it is read the same way, in this tab."], [importInstead(true)]);
        return;
      case "abandoned":
        screen("abandoned", "The provider did not send you back.", [
          `This preview is invite-only. ${name()} only lets accounts it has listed for this app sign in, and an account that is not listed stays on its page. Nothing was read.`,
        ], [importInstead(true), tryAgainLeaving()]);
        return;
      case "consent":
        return renderConsent();
      case "invite":
        return renderInvite();
      case "leaving":
        return renderLeaving();
    }
  }

  /** After a failed return: reset to the entry screen and give focus back to the Connect card. */
  const tryAgainLeaving = (primary = false) => button("Try again", async () => {
    dropToken();
    await entry();
    if (!destroyed) opts.onBackToEntry();
  }, primary, "data-try-again");

  async function renderConsent(lead?: string) {
    const t = await api<{ policy_version: string; age_statement: { text: string; text_hash: string }; texts: { purpose: string; title: string; body: string; text_hash: string; storage?: string; retention?: string; withdraw?: string }[] }>("GET", "/v1/consents/texts?locale=en");
    if (destroyed) return;
    const text = t.ok ? t.data.texts.find((x) => x.purpose === "make_artwork") : undefined;
    if (!text) {
      screen("error", "The consent text could not be loaded.", ["Nothing was read. Try again in a moment."], [tryAgain()]);
      return;
    }
    const id = `gk-c-${Math.random().toString(36).slice(2, 8)}`;
    const age = el("input", { type: "checkbox", id: `${id}-age`, "data-consent-age": "" }) as HTMLInputElement;
    const why = el("p", { class: "ga-meta", id: `${id}-why` }, "Confirm your age first.");
    const agree = button("Agree and continue", async () => {
      if (!age.checked) return;
      agree.setAttribute("disabled", "");
      const r = await api("POST", "/v1/consents", { purpose: "make_artwork", policy_version: t.data.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" });
      if (destroyed) return;
      if (!r.ok) {
        screen("error", "Your consent could not be recorded.", ["Nothing was read. Try again in a moment."], [tryAgain()]);
        return;
      }
      render(decideEntry(provider, true));
    }, true, "data-consent-agree");
    agree.setAttribute("disabled", "");
    agree.setAttribute("aria-describedby", `${id}-why`);
    age.addEventListener("change", () => {
      if (age.checked) { agree.removeAttribute("disabled"); why.textContent = ""; } else { agree.setAttribute("disabled", ""); why.textContent = "Confirm your age first."; }
    });
    const notNow = button("Not now", () => {
      screen("consent_declined", "Nothing was connected.", ["You can connect later, or import a file instead."], []);
      opts.onBackToEntry();
    }, false, "data-consent-not-now");
    screen("consent", text.title, [...(lead ? [lead] : []), text.body, el("div", { class: "ga-check" }, age, el("label", { for: `${id}-age` }, t.data.age_statement.text)), why], [agree, notNow], undefined, { aside: consentBrief(text) });
  }

  function renderInvite() {
    const id = `gk-i-${Math.random().toString(36).slice(2, 8)}`;
    const input = el("input", { type: "text", class: "ga-input", id, autocomplete: "off", spellcheck: "false", "data-invite-code": "", maxlength: "128" }) as HTMLInputElement;
    const err = el("p", { role: "alert", class: "ga-meta", "data-invite-error": "" });
    const submit = button("Use this code", async () => {
      const code = input.value.trim();
      if (!code) { err.textContent = "Enter the code from your invitation."; input.focus(); return; }
      const r = await api("POST", `/v1/connect/${encodeURIComponent(provider!.key)}/invite`, { code });
      if (destroyed) return;
      if (r.ok) { provider = { ...provider!, invited: true }; renderLeaving(); return; }
      err.textContent = r.status === 429 ? "Too many tries. Wait an hour, or import a file instead." : "That code did not work. Check it and try again.";
      input.focus();
    }, true, "data-invite-submit");
    screen("invite", "Connecting is an invite-only preview.", [
      `For now ${name()} lets only invited accounts connect. If you have an invitation code, enter it here.`,
      el("label", { for: id }, "Invitation code"), input, err,
    ], [submit, importInstead()]);
  }

  /** `back`: the screen Stay here returns to while a connection is still held; without it, the Connect card. */
  function renderLeaving(back?: () => void) {
    const n = leavingNotice(provider!, connectStatement(typeof document === "undefined" ? null : document, opts.connectStatement));
    const go = el("a", { class: "ga-btn ga-btn--accent", href: "#", "data-leaving-continue": "" }, `Continue to ${n.place}`);
    go.addEventListener("click", (e) => {
      e.preventDefault();
      location.assign(beginLeaving(provider!.key, "make", opts.originId ?? "make-connect-card"));
    });
    // The href is the real start URL, so the link works as a link; the click handler stores the origin first.
    go.setAttribute("href", `${apiBase()}/v1/connect/${encodeURIComponent(provider!.key)}/start?return=make`);
    const stay = button("Stay here", () => {
      if (!back) { opts.onBackToEntry(); return; }
      back();
      body.querySelector<HTMLElement>("[data-reconnect], [data-picker-action=reconnect]")?.focus();
    }, false, "data-leaving-stay");
    screen("leaving", n.heading, [...n.body, ...(back ? ["Continuing ends the connection you have now."] : [])], [go, stay], undefined, { hint: n.hint, aside: n.aside });
  }

  // ------------------------------------------------------------------ return

  async function returned() {
    screen("returning", "Checking what the provider sent back…", [], []);
    const loaded = await loadProvider();
    clearReturnParam();
    const origin = takeOrigin();
    if (destroyed) return;
    if (loaded !== "ok" || !provider) { screen("error", "The connection did not work.", ["Nothing was read."], [tryAgain()]); return; }
    const o: ReturnOutcome = await exchangeToken(provider.key);
    if (destroyed) return;
    opts.onReturnFocus?.(origin);
    switch (o.state) {
      case "granted":
        return granted(o);
      case "partial": {
        const missing = (o.scopes_missing ?? []).map((k) => SCOPE_SHORT[k] ?? k);
        const show = () => screen("partial", "Some access was not granted.", [
          `${name()} did not allow ${missing.join(" and ")}.`, partialWords(o.scopes_missing ?? []),
        ], [button("Continue with what was granted", () => granted(o), true, "data-partial-continue"), connectAgain(show)],
        "Some access was not granted.");
        show();
        holdToken(o);
        return;
      }
      case "denied":
        screen("denied", "You did not allow access.", ["Nothing was read."], [importInstead(true), tryAgainLeaving()]);
        return;
      case "expired":
        screen("expired", "The connection has ended.", ["Connections last for one import. Connect again to choose another window."], [reconnect()]);
        return;
      case "consent_required":
        // Withdrawn while away (e.g. from /account/ in another tab): nothing was exchanged or read.
        return renderConsent("Your consent was withdrawn, so nothing was read. Agree again to connect.");
      default:
        screen("error", "The connection did not work.", ["Nothing was read. Try again; if it keeps failing, import a file instead."], [tryAgainLeaving(true), importInstead()]);
    }
  }

  /** The held token is not dropped: leaving the page revokes it (armPagehideRevoke), and Stay here still has it. */
  const connectAgain = (back: () => void, primary = false) => button("Connect again", () => renderLeaving(back), primary, "data-reconnect");
  const reconnect = (primary = true) => button("Reconnect", () => { dropToken(); void entry(); }, primary, "data-reconnect");

  function holdToken(o: ReturnOutcome) {
    if (token || !o.token) return;
    token = o.token;
    providerApi = o.api_base ?? "";
    adapter = opts.adapterFor
      ? opts.adapterFor(provider!.key, providerApi)
      : provider!.key === "mock"
        // The mock provider exists only under CONNECT_MOCK=1 (never in production); its data
        // scenario may come from the page (tests and local runs on the real /make/ shell).
        ? createMockAdapter({ apiBase: providerApi, data: opts.mockData ?? (globalThis as { GA_MOCK_DATA?: string }).GA_MOCK_DATA, granted: o.scopes_granted })
        : createGoogleHealthAdapter({ apiBase: providerApi, now: () => now() * 1000 });
    disarm = armPagehideRevoke(provider!.key, () => token, window, () => { revokedOnHide = true; dropToken(); });
  }

  async function lostAccess() {
    dropToken();
    if (provider) await reportProvider401(provider.key);
    screen("expired", "The connection has ended.", [`${name()} no longer accepts this connection. Nothing more was read.`], [reconnect()]);
  }

  async function granted(o: ReturnOutcome) {
    holdToken(o);
    let cancelled = false;
    screen("reading", "Reading your windows…", ["Your browser is asking the provider for the list of nights and workouts."], [
      button("Cancel", () => { cancelled = true; adapter?.abort(); screen("error", "Reading the windows was cancelled.", ["Nothing was kept."], [button("Try again", () => granted(o), true, "data-try-again"), importInstead()]); }, false, "data-list-cancel"),
    ]);
    try {
      windows = await bounded(adapter!.listWindows(token!));
    } catch (e) {
      if (destroyed || cancelled) return;
      if (e instanceof ConnectError && e.code === "reauth") return lostAccess();
      if (e instanceof ConnectError && e.code === "no_device") {
        dropToken();
        screen("nodevice", "No device on this account.", [
          `${name()} has no wearable linked to this account, so there is nothing to read. Link the device in its own app, then connect again; or import a file.`,
        ], [importInstead(true), reconnect(false)]);
        return;
      }
      const slow = e instanceof ConnectError && e.code === "timeout";
      screen("error", slow ? "The provider took too long to answer." : "The windows could not be read.", ["Nothing was kept. Try again in a moment."], [button("Try again", () => granted(o), true, "data-try-again"), importInstead()]);
      return;
    }
    if (destroyed) return;
    showWindows();
  }

  function showWindows() {
    const list = windows!;
    const st = listState(list, now());
    // What we were not allowed to look at is never called absent or old.
    const refused = list.missing.map((m) => MISSING[m][1]);
    const seen = refused.length > 1 ? null : list.missing[0] === "exercise" ? "nights" : list.missing[0] === "sleep" ? "workouts" : "nights or workouts";
    if (st === "empty") {
      screen("empty", !refused.length ? "No nights or workouts yet." : seen ? `No ${seen} found.` : "No nights or workouts could be listed.", [...(seen ? [`The account has no recorded ${seen} in the period we can read.`] : []), ...refused], [
        ...(refused.length ? [connectAgain(showWindows, true)] : []),
        button("Choose another source", () => { dropToken(); opts.onBackToEntry(); }, !refused.length, "data-another-source"),
      ]);
      return;
    }
    if (st === "stale_all") {
      const day = newestDayWords(list, locale);
      screen("stale", refused.length ? `No recent ${seen}.` : "The device has not synced recently.", [`The newest ${refused.length ? seen!.slice(0, -1) : "data"} is from ${day ?? "an unknown day"}. Sync the device app, then refresh.`, ...refused], [
        button("Refresh", () => granted({ state: "granted" }), true, "data-refresh"),
        ...(refused.length ? [connectAgain(showWindows)] : []),
        importInstead(),
      ]);
      return;
    }
    current = "windows";
    root.dataset.connectState = "windows";
    // Beside the "nights only" notice too: a missing permission does not hide a clock change.
    const notice = list.windows.some((w) => w.utc_offset_start_s !== w.utc_offset_end_s)
      ? el("p", { class: "gk-notice", role: "note", "data-timezone-notice": "" }, "One of these windows crosses a change of UTC offset; it is shown with both offsets, and its duration is elapsed time.")
      : null;
    const holder = el("div", {});
    body.replaceChildren(...(notice ? [notice] : []), holder);
    mountPicker(holder, windowListToPicker(list, name(), now()), {
      locale,
      deviceZone,
      emit: opts.emit,
      onContinue: ({ selection }) => void readOne(selection.candidate_id),
      onAction: (a) => { if (a === "reconnect") renderLeaving(showWindows); },
    });
    body.append(el("div", { class: "ga-actions gk-connect-actions" }, button("Disconnect", () => void disconnectMidFlow(), false, "data-connect-disconnect")));
    const h = holder.querySelector<HTMLElement>("[data-picker-heading]");
    h?.focus();
    status.textContent = "";
    setTimeout(() => { if (!destroyed) status.textContent = `${list.windows.length} windows found.`; }, 30);
  }

  /** Disconnect with the token still held: revoke once, abort any read, back to the entry step. */
  async function disconnectMidFlow() {
    if (!provider) return;
    const spent = token;
    dropToken();
    windows = null;
    screen("disconnected", "Disconnecting…", [`Ending the connection to ${name()}. Nothing was kept.`], []);
    const r = await disconnectNow(provider.key, spent);
    if (destroyed) return;
    const words = r.provider_revoked
      ? `${name()} is disconnected. Nothing was read or kept.`
      : `The connection has ended here. ${name()} may still list GeneratedArt; you can remove it in its own settings.`;
    screen("disconnected", "Disconnected.", [words, connectionsLink()], [], words);
    opts.onBackToEntry();
  }

  async function readOne(id: string) {
    const w: ConnectWindow | undefined = windows?.windows.find((x) => x.id === id);
    if (!w || !token) return;
    const title = (windowListToPicker(windows!, name(), now()).candidates.find((c) => c.id === id)?.title) ?? "The window";
    screen("reading", `Reading ${title.toLowerCase()}…`, ["Your browser is reading only this window. Nothing is sent to us."], [button("Cancel", () => { adapter?.abort(); showWindows(); }, false, "data-read-cancel")]);
    try {
      const r = await bounded(adapter!.readWindow(token, w));
      if (destroyed) return;
      const series = timeSeriesToSeries(r.heart_rate, deviceZone);
      const spent = token;
      dropToken();
      void endAfterImport(provider!.key, spent);
      screen("done", `${title} is read.`, [`${r.heart_rate.samples.length} readings, kept in this browser only. The connection has ended.`, connectionsLink()], []);
      opts.onSeries(series, `${title} · ${name()} · read in this browser`);
    } catch (e) {
      if (destroyed) return;
      if (e instanceof ConnectError && e.code === "aborted") return;
      if (e instanceof ConnectError && e.code === "reauth") return lostAccess();
      const why = e instanceof ConnectError && e.code === "rate_limited" ? "The provider asked us to slow down. Wait a minute, then try again."
        : e instanceof ConnectError && e.code === "timeout" ? "The provider took too long to answer. Nothing was kept. Try again, or choose another window."
        : "Nothing was kept. Try again, or choose another window.";
      screen("error", "This window could not be read.", [why], [
        button("Back to the windows", () => showWindows(), true, "data-back-windows"),
      ]);
    }
  }

  // ------------------------------------------------------------------ start
  if (hasReturnParam()) void returned();
  else void entry();

  return {
    state: () => current,
    destroy() {
      destroyed = true;
      if (typeof removeEventListener === "function") removeEventListener("pageshow", onShow as EventListener);
      if (token && provider) void endAfterImport(provider.key, token);
      dropToken();
      root.textContent = "";
    },
  };
}
