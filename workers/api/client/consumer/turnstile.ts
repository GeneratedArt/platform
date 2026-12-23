// Turnstile for consumer pages (REL-102 #42). The widget script is loaded
// only when a token is actually needed (explicit render), never on page
// load. Dev and CI pages set data-ga-turnstile-mock="1" on <body> and get
// the token the API accepts under TURNSTILE_MOCK=1.
declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, opts: Record<string, unknown>): string;
      remove(id: string): void;
    };
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("turnstile_load_failed"));
    document.head.append(s);
  });
}

/** Whether this build can answer the bot check at all. Without it nobody without a session gets one. */
export function turnstileAvailable(): boolean {
  const body = document.body.dataset;
  return body.gaTurnstileMock === "1" || !!body.gaTurnstileSitekey;
}

export async function turnstileToken(action: "guest_session" | "email_start" | "order_lookup" | "support_request", host?: HTMLElement | null): Promise<string | null> {
  const body = document.body.dataset;
  if (body.gaTurnstileMock === "1") return "mock-pass";
  const sitekey = body.gaTurnstileSitekey;
  if (!sitekey) return null;
  await loadScript();
  const el = host ?? document.querySelector<HTMLElement>("[data-ga-turnstile]") ?? document.body;
  return new Promise((resolve) => {
    const id = window.turnstile!.render(el, {
      sitekey,
      action,
      callback: (t: string) => {
        resolve(t);
        window.setTimeout(() => window.turnstile?.remove(id), 0);
      },
      "error-callback": () => resolve(null),
      "timeout-callback": () => resolve(null),
    });
  });
}
