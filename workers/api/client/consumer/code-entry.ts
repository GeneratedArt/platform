// Email code entry (REL-103 #43; mounted on /account/ by REL-109 #47 and
// in the /make/ Keep prompt).
//
// Two steps in one component: the email field, then ONE pasteable code
// field (inputmode=numeric, autocomplete=one-time-code). States from board
// B1 `code`: default, wrong, expired, locked. Messages use role=alert and
// keep focus in the field; a successful verify calls onVerified and the
// host decides where focus goes (Keep on /make/, the h1 on /account/).
// sessionStorage `ga.signin` = {challenge_id, started_at}; removed on
// success or expiry. No address, code or id is ever put in the URL.
import { api, h } from "./api";

export interface VerifiedResult {
  account: { id: string; kind: "member" };
  upgraded: boolean;
  merged: boolean;
}

export interface CodeEntryOptions {
  // Heading text for the email step. Default "Sign in with your email."
  emailHeading?: string;
  // Called after a 200 from verify.
  onVerified: (r: VerifiedResult) => void;
  // Turnstile token provider for callers without a session (optional).
  turnstile?: () => Promise<string | null>;
  // No code can be sent from here (no session and no bot check on this build):
  // the email step says so and its field and button are off.
  closed?: boolean;
  headingLevel?: "h1" | "h2" | "h3";
}

const STORE_KEY = "ga.signin";
const NOT_OPEN = "Email sign-in is not available yet.";
// The server's answers for a sign-in that is switched off or not set up: trying again cannot help.
const NOT_OPEN_CODES = ["signin_unavailable", "turnstile_unconfigured", "auth_unconfigured", "consumer_unconfigured"];
const CODE_TTL_MS = 10 * 60 * 1000;

interface Stored {
  challenge_id: string;
  started_at: number;
}

function readStored(): Stored | null {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Stored;
    if (typeof s.challenge_id !== "string" || Date.now() - s.started_at > CODE_TTL_MS) {
      sessionStorage.removeItem(STORE_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function clearSignInState(): void {
  try {
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* storage may be unavailable */
  }
}

export function normaliseCode(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

export function mountCodeEntry(root: HTMLElement, opts: CodeEntryOptions): { reset(): void } {
  const H = opts.headingLevel ?? "h1";
  let challengeId: string | null = readStored()?.challenge_id ?? null;
  let resendAt = 0;
  let timer: number | undefined;

  function renderEmail(error?: string) {
    root.replaceChildren();
    const heading = h(H, { tabindex: "-1", class: "ga-h2" }, opts.emailHeading ?? "Sign in with your email.");
    const input = h("input", {
      id: "ga-signin-email",
      type: "email",
      name: "email",
      // "webauthn" lets the browser offer a saved passkey here (REL-104 #88).
      autocomplete: "username webauthn",
      inputmode: "email",
      required: true,
      disabled: opts.closed,
      class: "ga-input",
      "aria-describedby": "ga-signin-email-help" + (error ? " ga-signin-email-err" : ""),
      "aria-invalid": error ? "true" : undefined,
    });
    const form = h(
      "form",
      { class: "ga-form", novalidate: true },
      h("label", { for: "ga-signin-email", class: "ga-label" }, "Email address"),
      input,
      opts.closed ? h("p", { id: "ga-signin-email-help", class: "ga-notice" }, NOT_OPEN) : h(
        "p",
        { id: "ga-signin-email-help", class: "ga-meta" },
        "We send a 6-digit code to this address to sign you in. The code works for 10 minutes. There is no password. ",
        "We show the same message for every address, so this page cannot be used to find out who has an account.",
      ),
      error ? h("p", { id: "ga-signin-email-err", role: "alert", class: "ga-notice ga-notice--warn" }, error) : null,
      h("button", { type: "submit", class: "ga-btn ga-btn--accent", disabled: opts.closed }, "Send the code"),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = input.value.trim();
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        renderEmail("Enter an email address, for example visitor@example.com.");
        root.querySelector<HTMLInputElement>("#ga-signin-email")!.focus();
        return;
      }
      const btn = form.querySelector("button")!;
      btn.setAttribute("disabled", "");
      const body: Record<string, string> = { email };
      if (opts.turnstile) {
        const token = await opts.turnstile();
        if (token) body.turnstile_token = token;
      }
      const r = await api<{ challenge_id: string; resend_after: number }>("POST", "/v1/auth/email/start", body);
      btn.removeAttribute("disabled");
      if (r.status === 202) {
        challengeId = r.data.challenge_id;
        resendAt = Date.now() + (r.data.resend_after ?? 60) * 1000;
        try {
          sessionStorage.setItem(STORE_KEY, JSON.stringify({ challenge_id: challengeId, started_at: Date.now() }));
        } catch {
          /* ignore */
        }
        renderCode();
        return;
      }
      const msg =
        r.data.error === "invalid_email"
          ? "Enter an email address, for example visitor@example.com."
          : r.data.error === "rate_limited"
            ? `Too many requests. Wait ${r.headers.get("retry-after") ?? "a minute"} seconds, then try again.`
            : r.data.error === "already_signed_in"
              ? "You are already signed in."
              : NOT_OPEN_CODES.includes(r.data.error ?? "")
                ? NOT_OPEN
                : "The code could not be sent. Try again in a moment.";
      renderEmail(msg);
      root.querySelector<HTMLInputElement>("#ga-signin-email")!.value = email;
      root.querySelector<HTMLInputElement>("#ga-signin-email")!.focus();
    });
    root.append(heading, form);
    heading.focus();
  }

  function renderCode(state: "default" | "wrong" | "expired" | "locked" | "leaving" = "default") {
    window.clearInterval(timer);
    root.replaceChildren();
    const heading = h(H, { tabindex: "-1", class: "ga-h2" }, state === "locked" ? "Too many tries for this code." : state === "expired" ? "This code has expired." : state === "leaving" ? "This account is being deleted." : "Enter the 6-digit code.");
    const messages: Record<string, string> = {
      wrong: "That code is not right. Check the latest message and try again.",
      expired: "The code worked for 10 minutes and has run out. Send a new one.",
      locked: "This code no longer works after 5 tries. Send a new one.",
      leaving: "You asked for this account to be deleted, and that is not finished yet. You can use this email again once it is, usually within a day.",
    };
    const blocked = state === "expired" || state === "locked" || state === "leaving";
    const input = h("input", {
      id: "ga-signin-code",
      name: "code",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      class: "ga-input ga-input--code",
      maxlength: "12",
      spellcheck: "false",
      disabled: blocked,
      "aria-describedby": "ga-signin-code-help" + (state !== "default" ? " ga-signin-code-err" : ""),
      "aria-invalid": state === "wrong" ? "true" : undefined,
    });
    const resend = h("button", { type: "button", class: "ga-btn" }, "Send a new code");
    const wait = h("span", { class: "ga-meta", "aria-live": "polite" });
    const form = h(
      "form",
      { class: "ga-form", novalidate: true },
      h("label", { for: "ga-signin-code", class: "ga-label" }, "6-digit code"),
      input,
      h("p", { id: "ga-signin-code-help", class: "ga-meta" }, "If this address can receive mail, a code is on its way. 6 digits · 10 minutes · once · 5 tries per code. You can paste it."),
      state !== "default" ? h("p", { id: "ga-signin-code-err", role: "alert", class: "ga-notice ga-notice--warn" }, messages[state]) : null,
      h("div", { class: "ga-row" }, blocked ? null : h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Verify"), resend, wait),
      h("button", { type: "button", class: "ga-link-btn", "data-change-email": true }, "Use a different email address"),
    );
    const tick = () => {
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      if (left > 0 && !blocked) {
        resend.setAttribute("disabled", "");
        wait.textContent = `You can ask for a new code in ${left} s.`;
      } else {
        resend.removeAttribute("disabled");
        wait.textContent = "";
        window.clearInterval(timer);
      }
    };
    tick();
    timer = window.setInterval(tick, 1000);
    resend.addEventListener("click", () => {
      clearSignInState();
      challengeId = null;
      renderEmail();
    });
    form.querySelector("[data-change-email]")!.addEventListener("click", () => {
      clearSignInState();
      challengeId = null;
      renderEmail();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = normaliseCode(input.value);
      if (!/^\d{6}$/.test(code) || !challengeId) {
        renderCode("wrong");
        root.querySelector<HTMLInputElement>("#ga-signin-code")!.focus();
        return;
      }
      const r = await api<VerifiedResult>("POST", "/v1/auth/email/verify", { challenge_id: challengeId, code });
      if (r.status === 200) {
        window.clearInterval(timer);
        clearSignInState();
        opts.onVerified(r.data);
        return;
      }
      const next = r.data.error === "code_expired" ? "expired" : r.data.error === "too_many_attempts" ? "locked" : r.data.error === "deletion_in_progress" ? "leaving" : "wrong";
      if (next !== "wrong") clearSignInState();
      renderCode(next);
      const field = root.querySelector<HTMLInputElement>("#ga-signin-code")!;
      if (next === "wrong") {
        field.focus();
      } else {
        const alert = root.querySelector<HTMLElement>("[role=alert]");
        alert?.setAttribute("tabindex", "-1");
        alert?.focus();
      }
    });
    root.append(heading, form);
    if (state === "default") heading.focus();
  }

  if (challengeId) renderCode();
  else renderEmail();
  return {
    reset() {
      clearSignInState();
      challengeId = null;
      renderEmail();
    },
  };
}
