/**
 * The /make/ Keep step for the visitor's own data (REL-306 #52): the bridge
 * between the shell (make.ts, which owns the captures, the chosen window and
 * its bands) and Keep (keep.ts, REL-306, which owns POST /v1/pieces, the
 * progress list, Retry and the offline notice).
 *
 * It adds these things, and nothing in make.ts beyond one mount call:
 *   - a "Keep this piece" button for the capture in use, disabled with a
 *     written reason for an example capture or before any own capture;
 *   - the Keep prompt (#44's keep_recipe checkbox): the server's own texts
 *     for make_artwork and keep_recipe from GET /v1/consents/texts, each with
 *     a real, unticked checkbox, plus the 18+ statement. Nothing is posted
 *     until the visitor ticks them and presses Keep; a purpose already given
 *     is not asked again. A visitor without a session gets a guest session
 *     first; when that or the consent call fails, Keep says which it was and
 *     the ticks stay;
 *   - the address of a visitor who is not signed in, and the emailed code right
 *     here (consumer/code-entry.ts), so the piece is kept as soon as the code is
 *     accepted. A visitor who goes to /account/ instead is brought back by
 *     `resume`, which finishes that one Keep only if it is still the same one;
 *   - what is stored and what is never sent, and "Clear this device";
 *   - the mountKeep() call with the capture, the 0..1 recipe and the D4
 *     bands. An example is never sent: keep-model refuses it before any
 *     request, and so does the server.
 */
import { mountKeep, type KeepView } from "./keep";
import { keepable, EXAMPLE_GUARD, type CaptureRecord } from "./captures";
import { api, apiBase, getSession } from "../consumer/api";
import { clearControl, clearedText, type Cleared } from "../consumer/clear-device";
import { mountCodeEntry } from "../consumer/code-entry";
import { bindKeepKeys, currentOwner, ownerTag, saveKeepIntent, tabStore, takeKeepIntent } from "../consumer/keep-scope";
import { ensureGuest } from "../consumer/session";
import { turnstileAvailable, turnstileToken } from "../consumer/turnstile";
import { announce } from "../lib/a11y";
import { sessionRead } from "../lib/sessionRead";
import { CONSENT_CHANGED, CONSENT_NOT_RECORDED, CONSENT_TEXT_DOWN, KEEP_NOT_OPEN, NO_SESSION, hasKey, keepFailure, keyFor, type KeepState } from "./keep-model";

export interface KeepSource {
  /** The capture in use, or undefined before the first capture. */
  capture(): CaptureRecord | undefined;
  /** The chosen own window's recipe (0..1 points); null for an example window. */
  recipe(): number[] | null;
  /** The D4 bands the picker computed for the chosen own window. */
  provenance(): { signal_kind?: string | null; duration_band?: string | null; coverage_band?: string | null };
  draftId?(): string | null;
}

export interface KeepStepOptions {
  /** Where "Sign in" goes; a function is read when Keep starts, so it can carry the draft's current URL. */
  signInHref?: string | (() => string);
  onKept?: (pieceId: string) => void;
  /** The before-Keep statement of _data/ga_copy.yml, shown with the draft. */
  beforeKeep?: string;
  /** "Clear this device", after its question; without it the control is not shown. */
  clear?: () => Promise<Cleared>;
  /** Tests only: the Idempotency-Key store handed to keep.ts. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

export interface KeepStep {
  refresh(): void;
  /** Once, after the draft is restored: finish the Keep that sent the visitor to sign in, or say that the piece is not kept. */
  resume(): Promise<void>;
  destroy(): void;
}

type Texts = { policy_version: string; age_statement: { text: string; text_hash: string }; texts: { purpose: string; title: string; body: string; text_hash: string }[] };
const PURPOSES = ["make_artwork", "keep_recipe"] as const;
export const NO_CAPTURE = "Take a capture of your own data first.";
export const NOT_KEPT = "This piece is not kept yet. It is still a draft in this browser.";
export const SIGNED_IN_NOT_KEPT = "You are signed in, but this piece is not kept yet. Check it below, then press Keep this piece.";
export const ENTER_EMAIL = "Enter your email address to continue.";
export const CODE_NEXT = "Next, we email you a 6-digit code. The piece is kept once you have entered it.";
const NO_SIGN_IN = "Email sign-in is not available yet, so a new visitor cannot keep a piece yet. Your piece stays in this browser.";
export const CLOSED = "Keeping a piece is not available yet.";
export const TICK_FIRST = "Tick both boxes and confirm your age to keep this piece.";
/** One of the two agreements was given before, for example when a wearable was connected. */
export const TICK_ONE = "Tick the box and confirm your age to keep this piece.";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

// What POST /v1/pieces stores (src/consumer/pieces/handlers.ts) and what its body cannot carry (src/consumer/recipe.ts).
const STORED = [
  "The recipe, encrypted: up to 600 points without units",
  "A preview image of the piece",
  "The style and the engine version",
  "How far into the drawing you captured it, in seconds. Not a clock time",
  "Four labels: where the data came from, what kind of signal it is, a length band and a coverage band",
  "The day and time you kept it, and its kept number",
  "Your email address, to sign you in",
  "Your agreement, with the version of the text you read",
];
const NEVER_SENT = ["The readings themselves", "The date or time of the window", "Units of any kind", "The name of your device or your file"];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The D4 bands Keep sends must be the ones measured for this capture's window. A band that was
 * not kept (a draft saved before signal_kind could be stored, #243) is never filled in with a
 * guess such as "unknown" or "other": Keep waits until the window is chosen again.
 */
export const BANDS_MISSING = "Choose your window again to keep this piece: what kind of signal it is was not saved with your draft.";
type Bands = ReturnType<KeepSource["provenance"]>;
export const bandsComplete = (p: Bands) => !!(p.signal_kind && p.duration_band && p.coverage_band);

/** Why Keep is not available for this capture, or null when it is. */
export function keepBlocker(c: CaptureRecord | undefined, recipe: number[] | null, bands?: Bands): string | null {
  if (!c) return NO_CAPTURE;
  if (!keepable(c)) return EXAMPLE_GUARD;
  if (!recipe || recipe.length < 2) return NO_CAPTURE;
  if (bands && !bandsComplete(bands)) return BANDS_MISSING;
  return null;
}

export function mountKeepStep(host: HTMLElement, src: KeepSource, opts: KeepStepOptions = {}): KeepStep {
  const id = `gk-keep-${Math.random().toString(36).slice(2, 8)}`;
  const box = el("section", { class: "gk-keep-step", "data-keep-step": "", "aria-labelledby": `${id}-h` });
  const lede = el("p", { class: "ga-lede" });
  const note = el("p", { class: "ga-notice ga-notice--warn", id: `${id}-note`, "data-keep-note": "", tabindex: "-1", hidden: "" });
  const form = el("div", { "data-keep-form": "" });
  const list = (title: string, lines: string[]) => {
    const cell = el("div", { class: "ga-cell" });
    const ul = el("ul");
    ul.append(...lines.map((t) => el("li", {}, t)));
    cell.append(el("h4", { class: "ga-label" }, title), ul);
    return cell;
  };
  const stored = el("div", { class: "ga-cells gk-keep-stored", "data-keep-stored": "" });
  stored.append(list("Stored with us", STORED), list("Never sent to us", NEVER_SENT));
  const consent = el("fieldset", { class: "gk-keep-consent", "data-keep-consent": "" });
  const legend = el("legend", { class: "ga-h3" }, "Your agreement");
  consent.append(legend, el("p", { class: "ga-small ga-muted" }, "Every box starts empty. Nothing is ticked for you."));
  const consentBody = el("div", { "data-keep-consent-body": "" });
  consent.append(consentBody);
  const mail = el("div", { class: "gk-keep-mail", "data-keep-mail": "", hidden: "" });
  const email = el("input", { type: "email", id: `${id}-email`, class: "ga-input", autocomplete: "email", inputmode: "email", "data-keep-email": "", "aria-describedby": `${id}-mail` });
  mail.append(
    el("label", { for: `${id}-email`, class: "ga-label" }, "Email address"), email,
    el("p", { class: "ga-small ga-muted", id: `${id}-mail` }, "Keeping needs an account, so we send a 6-digit code to this address to sign you in. The code works for 10 minutes. There is no password."),
  );
  const btn = el("button", { type: "button", class: "ga-btn ga-btn--accent", "data-keep-own": "", "aria-describedby": `${id}-note ${id}-why` }, "Keep this piece") as HTMLButtonElement;
  const why = el("p", { class: "ga-small", id: `${id}-why`, "data-keep-why": "" });
  const press = el("div", { class: "ga-row" });
  press.append(btn, why);
  form.append(el("h3", { class: "ga-h3" }, "What is stored"), stored, consent, mail, press);
  const view = el("div", { "data-keep-view": "" });
  const check = el("div", { "data-keep-check": "" }); // the bot check, when it asks the visitor something
  const code = el("div", { class: "gk-keep-code", "data-keep-code": "" });
  const main = el("div", { class: "ga-split-main" });
  main.append(note, form, check, code, view);
  const split = el("div", { class: "ga-split" });
  split.append(main);
  const before = el("p", { class: "ga-small", "data-keep-before": "" }, opts.beforeKeep ?? "");
  const clear = opts.clear ? clearControl(async () => {
    if (busy) return;
    busy = true; sync(); // the piece cannot be kept while it is being cleared
    try {
      const c = await opts.clear!();
      if (!c.browser) return clearedText(c);
      // The page has started again, and says so there. "Keep it again" would still hold the cleared piece.
      keep?.destroy(); keep = null; sent = false;
      if (!closed) say("");
      announce(clearedText(c));
    } finally { busy = false; sync(); }
  }) : null;
  if (clear) {
    const side = el("aside", { class: "ga-split-side ga-panel gk-keep-draft", "aria-label": "Draft on this device" });
    const pad = el("div", { class: "ga-panel-pad" });
    side.append(pad);
    pad.append(
      el("p", { class: "ga-label" }, "Draft on this device"),
      before,
      el("p", { class: "ga-small" }, `A piece you do not keep stays in this browser for 30 days after your last change. After that it is removed the next time this page opens.`),
      clear,
    );
    split.append(side);
  }
  box.append(el("h2", { class: "ga-h2", id: `${id}-h` }, "Keep this piece."), lede, split);
  host.replaceChildren(box);

  /** A sentence above the form, until Keep is pressed. */
  function say(text: string) { note.textContent = text; note.hidden = !text; main.prepend(note); }
  /** The same, for a visitor who has just come back to the page: they are taken to it. */
  function tell(text: string) { say(text); announce(text); note.focus(); note.scrollIntoView({ block: "start" }); }

  let texts: Texts | null = null;
  let given = new Set<string>();
  const boxes = new Map<string, HTMLInputElement>();
  let age: HTMLInputElement | null = null;
  let keep: KeepView | null = null;
  let busy = false;
  /** Something made from the data may have been sent for the piece on this page. */
  let sent = false;
  /** No session, and no way to make one on this build. */
  let closed = false;
  /** Who is here, as far as this page knows. "unknown": the read failed, so nothing is claimed. */
  let who: "member" | "visitor" | "unknown" = "unknown";
  let signedInHere = false;
  /** The member this tab last had: read before a session that ended makes the tab forget it (keep-scope.ts). */
  let owner = currentOwner();

  async function loadSession(): Promise<void> {
    const r = await sessionRead(apiBase());
    const kind = (r.body as { account?: { kind?: string } } | null)?.account?.kind;
    who = kind === "member" ? "member" : kind === "guest" || r.status === 401 ? "visitor" : "unknown";
    if (who === "visitor" && r.status === 401 && !turnstileAvailable()) {
      // Nothing is asked for: no address and no agreement.
      who = "unknown";
      closed = true;
      say(NO_SIGN_IN);
    }
  }

  async function loadConsent(): Promise<void> {
    const [t, mine] = await Promise.all([
      api<Texts>("GET", "/v1/consents/texts?locale=en"),
      api<{ consents: { purpose: string; state: string }[] }>("GET", "/v1/consents"),
    ]);
    given = new Set(mine.ok ? mine.data.consents.filter((c) => c.state === "given").map((c) => c.purpose) : []);
    consentBody.replaceChildren();
    boxes.clear();
    age = null;
    if (!t.ok) {
      texts = null;
      consentBody.append(el("p", { class: "ga-meta", "data-keep-consent-error": "" }, "The consent text could not be loaded. Nothing was sent. Try Keep again in a moment."));
      return;
    }
    texts = t.data;
    const missing = PURPOSES.filter((p) => !given.has(p));
    if (!missing.length) { consent.hidden = true; return; }
    consent.hidden = false;
    for (const p of missing) {
      const text = texts.texts.find((x) => x.purpose === p);
      if (!text) continue;
      const cb = el("input", { type: "checkbox", id: `${id}-${p}`, "data-keep-consent-purpose": p }) as HTMLInputElement;
      const label = el("label", { for: `${id}-${p}` });
      label.append(cb, document.createTextNode(` ${text.title}`));
      const row = el("div", { class: "gk-keep-purpose" });
      row.append(label, el("p", { class: "ga-small ga-muted", id: `${id}-${p}-d` }, text.body));
      cb.setAttribute("aria-describedby", `${id}-${p}-d`);
      consentBody.append(row);
      boxes.set(p, cb);
      cb.addEventListener("change", sync);
    }
    age = el("input", { type: "checkbox", id: `${id}-age`, "data-keep-consent-age": "" }) as HTMLInputElement;
    const ageLabel = el("label", { for: `${id}-age` });
    ageLabel.append(age, document.createTextNode(` ${texts.age_statement.text}`));
    const ageRow = el("div", { class: "gk-keep-purpose" });
    ageRow.append(ageLabel);
    consentBody.append(ageRow);
    age.addEventListener("change", sync);
  }

  const ticked = () => [...boxes.values()].every((b) => b.checked) && (boxes.size === 0 || !!age?.checked);

  const addressMissing = () => who === "visitor" && !EMAIL.test(email.value.trim());

  function sync() {
    const blocker = keepBlocker(src.capture(), src.recipe(), src.provenance());
    const unticked = boxes.size > 0 && !ticked();
    const c = src.capture();
    if (c && hasKey(store(), c.capture_id)) sent = true;
    before.hidden = sent || !opts.beforeKeep;
    mail.hidden = who !== "visitor";
    if (closed) consent.hidden = true;
    lede.textContent = `${sent ? "Keeping sends us a recipe and a picture made from your data" : "Until now your data has stayed in this browser. Keeping is the first step that sends us anything made from it"}, so it needs your agreement${who === "visitor" ? " and an email address" : ""}.`;
    btn.disabled = !!blocker || closed || busy || unticked || addressMissing();
    clear?.off(busy);
    why.textContent = blocker ?? (closed ? CLOSED : busy ? "" : unticked ? (boxes.size > 1 ? TICK_FIRST : TICK_ONE) : addressMissing() ? ENTER_EMAIL : who === "visitor" ? CODE_NEXT : "");
  }

  const store = () => (opts.storage !== undefined ? opts.storage : tabStore());

  /** No answer from the server: offline, or a dropped connection. */
  const noAnswer = () => keepFailure(0, navigator.onLine === false ? "offline" : "dropped");

  /** Null once there is a session to record consent for, else why there is none. */
  async function noSession(): Promise<KeepState | null> {
    if (await ensureGuest(check).catch(() => null)) return null;
    // ensureGuest does not say why. 401 is a plain "no session"; anything else is the connection or the server.
    const r = await api("GET", "/v1/session");
    if (r.ok) return null;
    if (r.status === 0) return noAnswer();
    if (r.status !== 401) return CONSENT_NOT_RECORDED;
    return turnstileAvailable() ? NO_SESSION : KEEP_NOT_OPEN;
  }

  /** Posts each missing purpose; true when both are given, false when a box is not ticked, else what went wrong. */
  async function ensureConsent(): Promise<boolean | KeepState> {
    if (!texts) await loadConsent();
    if (!texts) return CONSENT_TEXT_DOWN;
    if (!ticked()) return false;
    if (PURPOSES.every((p) => given.has(p))) return true;
    const stopped = await noSession();
    if (stopped) return stopped;
    for (const [p, cb] of boxes) {
      if (given.has(p)) continue;
      const text = texts.texts.find((x) => x.purpose === p)!;
      const r = await api("POST", "/v1/consents", { purpose: p, policy_version: texts.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" });
      if (r.status === 409) { await loadConsent(); return texts ? CONSENT_CHANGED : CONSENT_TEXT_DOWN; }
      if (r.status === 0) return noAnswer();
      if (r.status === 401) return keepFailure(401, "unauthenticated");
      if (!r.ok) return CONSENT_NOT_RECORDED;
      given.add(p);
    }
    return PURPOSES.every((p) => given.has(p)) || CONSENT_TEXT_DOWN;
  }

  /**
   * True once a member is signed in. A guest gets a code at the address in the form and enters it
   * here; the capture this Keep was pressed for stays the one that is kept. False: back to the form.
   */
  async function signIn(): Promise<boolean> {
    const s = await getSession().catch(() => null);
    // No session to read: the server answers for itself at POST /v1/pieces.
    if (s?.account.kind !== "guest") return true;
    who = "visitor";
    if (addressMissing()) { sync(); return false; }
    form.hidden = true;
    const ok = await new Promise<boolean>((done) => {
      mountCodeEntry(code, {
        headingLevel: "h3",
        email: email.value.trim(),
        turnstile: () => turnstileToken("email_start", check),
        note: "Keep this tab open. When the code is accepted, this piece is kept. Until then it is still a draft in this browser.",
        cancel: { label: "Back to the piece", run: () => done(false) },
        onVerified: () => { who = "member"; signedInHere = true; sync(); done(true); }, // also when the visitor went back while it was checked
      });
    });
    code.replaceChildren();
    form.hidden = false;
    if (!ok) { say(NOT_KEPT); press.before(note); announce(NOT_KEPT); } // beside the button that gets the focus
    return ok;
  }

  /** Keep and "Keep it again": one at a time, and the button and the prompt are set right after either. */
  async function run(start: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true; say(""); sync();
    owner = currentOwner() ?? owner;
    try {
      await start();
    } finally {
      busy = false;
      // Only a refusal of consent we took as given needs a new prompt; any other failure keeps the ticks.
      const refused = keep?.state.kind === "failed" && !!(keep.state as { consent?: boolean }).consent && PURPOSES.every((p) => given.has(p));
      if (refused) await loadConsent();
      sync();
      // Consent given when the page loaded but withdrawn or expired since: keep.ts focused the
      // consent control before the prompt existed (the Keep button, now disabled), so move focus
      // to the first box of the prompt that has just reappeared.
      if (refused) (boxes.get("keep_recipe") ?? boxes.get("make_artwork") ?? age)?.focus();
      // The visitor went back, or has still to type an address.
      else if (keep?.state.kind === "idle") {
        const next = addressMissing() ? email : btn;
        // In WebKit focus() alone left the button off screen, so both are brought into view here.
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
        if (!note.hidden) note.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function keepNow() {
    const c = src.capture();
    const recipe = src.recipe();
    const p = src.provenance();
    if (keepBlocker(c, recipe, p)) return;
    void run(() => {
      keep?.destroy();
      keep = mountKeep(view, {
        capture: { capture_id: c!.capture_id, source_class: c!.source_class, is_example: c!.is_example, style: c!.style, engine_version: c!.engine_version, t_ms: c!.t_ms, src: c!.src },
        recipe: recipe!,
        provenance: { signal_kind: p.signal_kind!, duration_band: p.duration_band!, coverage_band: p.coverage_band! },
        draftId: src.draftId?.() ?? null,
      }, {
        ensureConsent,
        signIn,
        signedIn: () => signedInHere,
        onSend: () => { sent = true; sync(); },
        // Pressed with everything ticked, then sent to sign in: /make/ may finish this one Keep on return.
        onSignIn: () => {
          if (!texts || !ticked()) return;
          saveKeepIntent({ capture_id: c!.capture_id, policy_version: texts.policy_version, ticked: [...boxes.keys()].filter((p) => !given.has(p)), from: owner });
          // Made now, so a copy of this tab sends the same key.
          keyFor(store(), c!.capture_id, () => crypto.randomUUID());
        },
        consentControl: () => boxes.get("keep_recipe") ?? boxes.get("make_artwork") ?? age ?? btn,
        signInHref: opts.signInHref,
        // #243 §2: a key minted for another member, or before a sign-out, is forgotten first.
        bindKeys: async () => { await bindKeepKeys(await getSession().catch(() => null)); },
        onRetry: (again) => void run(again),
        onKept: opts.onKept,
        ...(opts.storage !== undefined ? { storage: opts.storage } : {}),
      });
      return keep.start();
    });
  }
  btn.addEventListener("click", keepNow);
  email.addEventListener("input", sync);
  email.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); btn.click(); } });
  // Back from /account/ to a page the browser kept alive: that Keep is over.
  const shown = (e: PageTransitionEvent) => { if (e.persisted && takeKeepIntent()) tell(NOT_KEPT); };
  window.addEventListener("pageshow", shown);

  const loaded = Promise.allSettled([loadConsent(), loadSession()]).then(sync);
  sync();

  async function resume(): Promise<void> {
    const intent = takeKeepIntent();
    if (!intent) return;
    await loaded;
    const s = await getSession().catch(() => null);
    const member = s?.account.kind === "member";
    const same = member && !!intent.to && intent.to === (await ownerTag(s!.account.id)) && texts?.policy_version === intent.policy_version
      && src.capture()?.capture_id === intent.capture_id && !keepBlocker(src.capture(), src.recipe(), src.provenance());
    if (busy) return;
    // A box that is shown now but was not waiting then stands for an agreement that was withdrawn since, or never asked for.
    if (!same || [...boxes.keys()].some((p) => !intent.ticked.includes(p))) {
      tell(closed ? NO_SIGN_IN : member ? SIGNED_IN_NOT_KEPT : NOT_KEPT);
      return;
    }
    who = "member";
    signedInHere = true;
    for (const b of boxes.values()) b.checked = true;
    if (age) age.checked = true;
    keepNow();
  }

  return {
    refresh: sync,
    resume,
    destroy() { window.removeEventListener("pageshow", shown); keep?.destroy(); host.replaceChildren(); },
  };
}
