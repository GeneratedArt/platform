// Email code entry (REL-103 #43; mounted on /account/ by REL-109 #47 and
// in the /make/ Keep prompt).
//
// Two steps in one component: the email field, then ONE pasteable code
// field (inputmode=numeric, autocomplete=one-time-code). States from board
// B1 `code`: default, wrong, expired, locked. Messages use role=alert and
// keep focus in the field; a successful verify calls onVerified and the
// host decides where focus goes (Keep on /make/, the h1 on /account/).
// sessionStorage `ga.signin` = {challenge_id, started_at}; removed on
// success or expiry. No address, code or id is ever put in the URL; the
// address lives in this page's memory only, so a reload forgets it.
import { api, h } from "./api";
import { signedIn } from "../lib/accountSlot";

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
  // Send a code to this address at once, whatever an earlier attempt left in the tab (Keep on /make/).
  email?: string;
  // One more sentence for the code step, such as what happens to the draft.
  note?: string;
  // Shows a button that leaves sign-in without a code.
  cancel?: { label: string; run: () => void };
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
  let challengeId: string | null = opts.email ? null : readStored()?.challenge_id ?? null;
  let address: string | null = null;
  let resendAt = 0;
  let timer: number | undefined;
  let working = false; // a code is being checked or a new one asked for

  const cancelButton = () => {
    if (!opts.cancel) return null;
    const b = h("button", { type: "button", class: "ga-link-btn", "data-signin-cancel": true }, opts.cancel.label);
    b.addEventListener("click", () => {
      window.clearInterval(timer);
      clearSignInState();
      opts.cancel!.run();
    });
    return b;
  };

  /** Asks for a code. Null once it is accepted, else what to tell the visitor. */
  async function start(email: string): Promise<string | null> {
    const body: Record<string, string> = { email };
    if (opts.turnstile) {
      const token = await opts.turnstile().catch(() => null); // its script did not load: the server answers for it
      if (token) body.turnstile_token = token;
    }
    const r = await api<{ challenge_id: string; resend_after: number }>("POST", "/v1/auth/email/start", body);
    if (r.status === 202) {
      challengeId = r.data.challenge_id;
      address = email;
      resendAt = Date.now() + (r.data.resend_after ?? 60) * 1000;
      try {
        sessionStorage.setItem(STORE_KEY, JSON.stringify({ challenge_id: challengeId, started_at: Date.now() }));
      } catch {
        /* ignore */
      }
      return null;
    }
    if (r.data.error === "rate_limited") {
      const wait = Number(r.headers.get("retry-after")) || 60;
      resendAt = Date.now() + wait * 1000;
      return `Too many requests. Wait ${wait} seconds, then try again.`;
    }
    return r.data.error === "invalid_email"
      ? "Enter an email address, for example visitor@example.com."
      : r.data.error === "already_signed_in"
        ? "You are already signed in."
        : NOT_OPEN_CODES.includes(r.data.error ?? "")
          ? NOT_OPEN
          : "The code could not be sent. Try again in a moment.";
  }

  function renderEmail(error?: string) {
    window.clearInterval(timer);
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
      h("div", { class: "ga-row" }, h("button", { type: "submit", class: "ga-btn ga-btn--accent", disabled: opts.closed }, "Send the code"), cancelButton()),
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
      const msg = await start(email);
      if (!form.isConnected) return; // left while it was sent
      btn.removeAttribute("disabled");
      if (msg === null) {
        renderCode();
        return;
      }
      renderEmail(msg);
      root.querySelector<HTMLInputElement>("#ga-signin-email")!.value = email;
      root.querySelector<HTMLInputElement>("#ga-signin-email")!.focus();
    });
    root.append(heading, form);
    heading.focus();
  }

  /** The address came with the call: the code goes out at once, and the form shows only if it cannot. */
  async function sendTo(email: string) {
    const text = h("p", { class: "ga-notice", role: "status", tabindex: "-1", "data-signin-sending": true }, `Sending a code to ${email}…`);
    root.replaceChildren(h(H, { class: "ga-h2" }, opts.emailHeading ?? "Sign in with your email."), text, h("div", { class: "ga-row" }, cancelButton()));
    text.focus();
    const msg = await start(email);
    if (!text.isConnected) return; // left while it was sent
    if (msg === null) return renderCode();
    renderEmail(msg);
    const input = root.querySelector<HTMLInputElement>("#ga-signin-email")!;
    input.value = email;
    input.focus();
  }

  /** `sent`: what came of "Send a new code" (`ok`: it was accepted), or why the code could not be checked. */
  function renderCode(state: "default" | "wrong" | "expired" | "locked" | "leaving" = "default", sent?: { ok: boolean; text: string }) {
    window.clearInterval(timer);
    working = false;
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
      "aria-describedby": "ga-signin-code-help" + (state !== "default" ? " ga-signin-code-err" : "") + (sent ? " ga-signin-code-sent" : ""),
      "aria-invalid": state === "wrong" ? "true" : undefined,
    });
    // A new code goes to the address in use. A reload forgets the address, so it is asked for again;
    // an account that is being deleted cannot be opened with another code.
    const resend = address && state !== "leaving" ? h("button", { type: "button", class: `ga-btn${blocked ? " ga-btn--accent" : ""}` }, "Send a new code") : null;
    const wait = h("span", { class: "ga-meta" }); // counts down each second, so it is not announced
    const live = h("span", { class: "ga-meta", role: "status" });
    const busy = (b: HTMLElement | null | undefined, text: string) => {
      working = true;
      b?.setAttribute("aria-disabled", "true"); // not `disabled`, which would drop the focus
      live.textContent = text;
    };
    const form = h(
      "form",
      { class: "ga-form", novalidate: true },
      h("label", { for: "ga-signin-code", class: "ga-label" }, "6-digit code"),
      input,
      h("p", { id: "ga-signin-code-help", class: "ga-meta" },
        ...(blocked
          ? address ? ["That code was for ", h("strong", { class: "ga-ink" }, address), "."] : []
          : ["If ", address ? h("strong", { class: "ga-ink" }, address) : "this address", " can receive mail, a code is on its way. 6 digits · 10 minutes · once · 5 tries per code. You can paste it. No email? Check the spam folder first."])),
      opts.note ? h("p", { class: "ga-meta" }, opts.note) : null,
      state !== "default" ? h("p", { id: "ga-signin-code-err", role: "alert", class: "ga-notice ga-notice--warn" }, messages[state]) : null,
      sent ? h("p", { id: "ga-signin-code-sent", role: sent.ok ? "status" : "alert", class: `ga-notice ga-notice--${sent.ok ? "ok" : "warn"}`, tabindex: "-1" }, sent.text) : null,
      h("div", { class: "ga-row" }, blocked ? null : h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Verify"), resend, wait, live),
      h("div", { class: "ga-row" }, h("button", { type: "button", class: "ga-link-btn", "data-change-email": true }, address ? "Use a different email address" : "Enter your email address again"), cancelButton()),
    );
    const tick = () => {
      if (!resend) return;
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      if (left > 0) {
        resend.setAttribute("disabled", "");
        wait.textContent = `You can ask for a new code in ${left} s.`;
      } else {
        if (resend.hasAttribute("disabled") && !working) live.textContent = "You can ask for a new code now.";
        resend.removeAttribute("disabled");
        wait.textContent = "";
        window.clearInterval(timer);
      }
    };
    tick();
    timer = window.setInterval(tick, 1000);
    resend?.addEventListener("click", async () => {
      if (working) return;
      const to = address!, typed = input.value;
      busy(resend, "Sending a new code…");
      const error = await start(to);
      if (!form.isConnected) return; // the visitor went on while it was sent
      if (error === null) {
        renderCode("default", { ok: true, text: `If ${to} can receive mail, a new code is on its way. Only the new code works here now.` });
        root.querySelector<HTMLInputElement>("#ga-signin-code")!.focus();
        return;
      }
      renderCode(state, { ok: false, text: error });
      root.querySelector<HTMLInputElement>("#ga-signin-code")!.value = typed;
      root.querySelector<HTMLElement>("#ga-signin-code-sent")!.focus();
    });
    form.querySelector("[data-change-email]")!.addEventListener("click", () => {
      clearSignInState();
      challengeId = null;
      renderEmail();
      if (address) root.querySelector<HTMLInputElement>("#ga-signin-email")!.value = address;
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (working) return;
      const typed = input.value;
      const code = normaliseCode(typed);
      if (!/^\d{6}$/.test(code) || !challengeId) {
        renderCode("wrong");
        root.querySelector<HTMLInputElement>("#ga-signin-code")!.focus();
        return;
      }
      busy(form.querySelector<HTMLElement>("[type=submit]"), "Checking the code…");
      const r = await api<VerifiedResult>("POST", "/v1/auth/email/verify", { challenge_id: challengeId, code });
      if (r.status === 200) {
        window.clearInterval(timer);
        clearSignInState();
        signedIn();
        opts.onVerified(r.data);
        return;
      }
      if (!form.isConnected) return; // the visitor went on while it was checked
      const next = ({ code_expired: "expired", too_many_attempts: "locked", deletion_in_progress: "leaving", invalid_code: "wrong" } as const)[r.data.error ?? ""];
      if (!next) {
        // No answer, or a failure that says nothing about the code.
        renderCode("default", { ok: false, text: "We could not check the code just now. Your digits are still here. Press Verify to try again." });
        const field = root.querySelector<HTMLInputElement>("#ga-signin-code")!;
        field.value = typed;
        field.focus();
        return;
      }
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
    if (state === "default" && !sent) heading.focus();
  }

  if (opts.email) void sendTo(opts.email);
  else if (challengeId) renderCode();
  else renderEmail();
  return {
    reset() {
      clearSignInState();
      challengeId = null;
      renderEmail();
    },
  };
}
