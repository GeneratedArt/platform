// Passkeys on /account/ (REL-104 #88). Optional and never required: every
// control here is hidden when the API answers 404 (PASSKEYS_ENABLED unset)
// or the browser has no WebAuthn. Feature-detected, never assumed.
import { startAuthentication, startRegistration, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill } from "@simplewebauthn/browser";
import { api, h, announce } from "./api";

const DISMISS_KEY = "ga.pk.dismissed";

export interface PasskeyView {
  id: string;
  label: string | null;
  device_type: string | null;
  backed_up: boolean;
  created_at: number;
  last_used_at: number | null;
}

/** Starts a passkey sign-in; resolves true when a session was issued. */
export async function signInWithPasskey(opts: { autofill?: boolean } = {}): Promise<boolean> {
  if (!browserSupportsWebAuthn()) return false;
  const o = await api<Record<string, unknown>>("POST", "/v1/auth/passkey/login/options");
  if (!o.ok) return false;
  try {
    const response = await startAuthentication({ optionsJSON: o.data as any, useBrowserAutofill: !!opts.autofill });
    const v = await api("POST", "/v1/auth/passkey/login/verify", { response });
    return v.ok;
  } catch {
    return false;
  }
}

/** Conditional UI on the email field when the browser supports it. */
export async function armPasskeyAutofill(onSignedIn: () => void): Promise<void> {
  if (!browserSupportsWebAuthn() || !(await browserSupportsWebAuthnAutofill().catch(() => false))) return;
  if (await signInWithPasskey({ autofill: true })) onSignedIn();
}

/** A "Sign in with a passkey" button, or null when passkeys are off here. `emailClosed`: there is no email code to fall back on. */
export async function passkeySignInButton(onSignedIn: () => void, status: HTMLElement | null, emailClosed = false): Promise<HTMLElement | null> {
  if (!browserSupportsWebAuthn()) return null;
  const probe = await api("POST", "/v1/auth/passkey/login/options");
  if (probe.status === 404 || probe.status === 503) return null;
  const b = h("button", { type: "button", class: "ga-btn" }, "Sign in with a passkey");
  b.addEventListener("click", async () => {
    if (await signInWithPasskey()) onSignedIn();
    else {
      announce(status, `That passkey did not work. ${emailClosed ? "Try again." : "Use the email code instead."}`);
      status?.focus();
    }
  });
  return b;
}

export async function addPasskey(): Promise<"added" | "cancelled" | "exists" | "limit" | "error"> {
  const o = await api<Record<string, unknown>>("POST", "/v1/auth/passkey/register/options");
  if (!o.ok) return "error";
  let response;
  try {
    response = await startRegistration({ optionsJSON: o.data as any });
  } catch {
    return "cancelled";
  }
  const v = await api<{ error?: string }>("POST", "/v1/auth/passkey/register/verify", { response, label: deviceLabel() });
  if (v.status === 201) return "added";
  if (v.data.error === "credential_exists") return "exists";
  if (v.data.error === "passkey_limit") return "limit";
  return "error";
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? "iPhone or iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "This device";
  return `${os} · ${new Date().toISOString().slice(0, 10)}`;
}

export async function listPasskeys(): Promise<PasskeyView[] | null> {
  const r = await api<{ passkeys: PasskeyView[] }>("GET", "/v1/auth/passkeys");
  return r.ok ? r.data.passkeys : null;
}

export function promptDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}
export function dismissPrompt(): void {
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
  } catch {
    /* storage may be unavailable */
  }
}

/**
 * The optional prompt after an email sign-in: "Add a passkey" or "Not now".
 * Not now → focus returns to `returnFocus`, and the prompt stays away for
 * the rest of this browser session.
 */
export function renderPasskeyPrompt(host: HTMLElement, returnFocus: () => void, status: HTMLElement | null, onAdded: () => void): void {
  const add = h("button", { type: "button", class: "ga-btn ga-btn--accent" }, "Add a passkey");
  const later = h("button", { type: "button", class: "ga-btn" }, "Not now");
  const box = h(
    "section",
    { class: "ga-notice", "aria-labelledby": "pk-prompt-h", "data-passkey-prompt": true },
    h("h2", { id: "pk-prompt-h", class: "ga-h4", tabindex: "-1" }, "Sign in faster next time"),
    h("p", {}, "A passkey lets this device sign you in with its screen lock instead of an emailed code. It is optional; the email code keeps working."),
    h("div", { class: "ga-row" }, add, later),
  );
  later.addEventListener("click", () => {
    dismissPrompt();
    box.remove();
    returnFocus();
  });
  add.addEventListener("click", async () => {
    const r = await addPasskey();
    if (r === "added" || r === "exists") {
      dismissPrompt();
      box.remove();
      announce(status, r === "added" ? "Passkey added. You can sign in with it next time." : "This device already has a passkey for your account.");
      onAdded();
      return;
    }
    if (r === "cancelled") return;
    announce(status, r === "limit" ? "You already have 10 passkeys. Remove one first." : "The passkey could not be added. Try again.");
    status?.focus();
  });
  host.prepend(box);
}
