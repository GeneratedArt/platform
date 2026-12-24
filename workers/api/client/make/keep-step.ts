/**
 * The /make/ Keep step for the visitor's own data (REL-306 #52): the bridge
 * between the shell (make.ts, which owns the captures, the chosen window and
 * its bands) and Keep (keep.ts, REL-306, which owns POST /v1/pieces, the
 * progress list, Retry and the offline notice).
 *
 * It adds three things, and nothing in make.ts beyond one mount call:
 *   - a "Keep this piece" button for the capture in use, disabled with a
 *     written reason for an example capture or before any own capture;
 *   - the Keep prompt (#44's keep_recipe checkbox): the server's own texts
 *     for make_artwork and keep_recipe from GET /v1/consents/texts, each with
 *     a real, unticked checkbox, plus the 18+ statement. Nothing is posted
 *     until the visitor ticks them and presses Keep; a purpose already given
 *     is not asked again. A visitor without a session gets a guest session
 *     first; when that or the consent call fails, Keep says which it was and
 *     the ticks stay;
 *   - the mountKeep() call with the capture, the 0..1 recipe and the D4
 *     bands. An example is never sent: keep-model refuses it before any
 *     request, and so does the server.
 */
import { mountKeep, type KeepView } from "./keep";
import { keepable, EXAMPLE_GUARD, type CaptureRecord } from "./captures";
import { api, getSession } from "../consumer/api";
import { bindKeepKeys } from "../consumer/keep-scope";
import { ensureGuest } from "../consumer/session";
import { turnstileAvailable } from "../consumer/turnstile";
import { CONSENT_CHANGED, CONSENT_NOT_RECORDED, CONSENT_TEXT_DOWN, KEEP_NOT_OPEN, NO_SESSION, keepFailure, type KeepState } from "./keep-model";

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
  /** Tests only: the Idempotency-Key store handed to keep.ts. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

export interface KeepStep { refresh(): void; destroy(): void }

type Texts = { policy_version: string; age_statement: { text: string; text_hash: string }; texts: { purpose: string; title: string; body: string; text_hash: string }[] };
const PURPOSES = ["make_artwork", "keep_recipe"] as const;
export const NO_CAPTURE = "Take a capture of your own data first.";
export const TICK_FIRST = "Tick both boxes and confirm your age to keep this piece.";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Why Keep is not available for this capture, or null when it is. */
/**
 * The D4 bands Keep sends must be the ones measured for this capture's window. A band that was
 * not kept (a draft saved before signal_kind could be stored, #243) is never filled in with a
 * guess such as "unknown" or "other": Keep waits until the window is chosen again.
 */
export const BANDS_MISSING = "Choose your window again to keep this piece: what kind of signal it is was not saved with your draft.";
type Bands = ReturnType<KeepSource["provenance"]>;
export const bandsComplete = (p: Bands) => !!(p.signal_kind && p.duration_band && p.coverage_band);

export function keepBlocker(c: CaptureRecord | undefined, recipe: number[] | null, bands?: Bands): string | null {
  if (!c) return NO_CAPTURE;
  if (!keepable(c)) return EXAMPLE_GUARD;
  if (!recipe || recipe.length < 2) return NO_CAPTURE;
  if (bands && !bandsComplete(bands)) return BANDS_MISSING;
  return null;
}

export function mountKeepStep(host: HTMLElement, src: KeepSource, opts: KeepStepOptions = {}): KeepStep {
  const id = `gk-keep-${Math.random().toString(36).slice(2, 8)}`;
  const box = el("div", { class: "gk-keep-step", "data-keep-step": "" });
  const consent = el("fieldset", { class: "gk-keep-consent", "data-keep-consent": "" });
  consent.append(el("legend", { class: "ga-label" }, "Before we keep it"));
  const consentBody = el("div", { "data-keep-consent-body": "" });
  consent.append(consentBody);
  const btn = el("button", { type: "button", class: "ga-btn ga-btn--accent", "data-keep-own": "", "aria-describedby": `${id}-why` }, "Keep this piece") as HTMLButtonElement;
  const why = el("p", { class: "ga-meta", id: `${id}-why`, "data-keep-why": "" });
  const view = el("div", { "data-keep-view": "" });
  const check = el("div", { "data-keep-check": "" }); // the bot check, when it asks the visitor something
  box.append(consent, btn, why, check, view);
  host.replaceChildren(box);

  let texts: Texts | null = null;
  let given = new Set<string>();
  const boxes = new Map<string, HTMLInputElement>();
  let age: HTMLInputElement | null = null;
  let keep: KeepView | null = null;
  let busy = false;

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
      row.append(label, el("p", { class: "ga-meta" }, text.body));
      consentBody.append(row);
      boxes.set(p, cb);
      cb.addEventListener("change", sync);
    }
    age = el("input", { type: "checkbox", id: `${id}-age`, "data-keep-consent-age": "" }) as HTMLInputElement;
    const ageLabel = el("label", { for: `${id}-age` });
    ageLabel.append(age, document.createTextNode(` ${texts.age_statement.text}`));
    consentBody.append(ageLabel);
    age.addEventListener("change", sync);
  }

  const ticked = () => [...boxes.values()].every((b) => b.checked) && (boxes.size === 0 || !!age?.checked);

  function sync() {
    const blocker = keepBlocker(src.capture(), src.recipe(), src.provenance());
    const unticked = boxes.size > 0 && !ticked();
    btn.disabled = !!blocker || busy || unticked;
    why.textContent = blocker ?? (unticked && !busy ? TICK_FIRST : "");
  }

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

  /** Keep and "Keep it again": one at a time, and the button and the prompt are set right after either. */
  async function run(start: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true; sync();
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
    }
  }

  btn.addEventListener("click", () => {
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
  });

  loadConsent().then(sync, sync);
  sync();
  return {
    refresh: sync,
    destroy() { keep?.destroy(); host.replaceChildren(); },
  };
}
