/**
 * Site chrome for the `ga` layout: the account slot in the header and the
 * small-screen menu. The account slot starts as a "Sign in" link to
 * /connect/ and becomes "@handle → Dashboard" once ga-auth confirms a
 * session. Nothing here is required for a page to work: if the API is
 * unreachable the link simply stays "Sign in".
 */
// Type-only: brings auth.ts's `window.GAAuth` declaration into scope. The
// runtime object comes from ga-auth.js, loaded separately on every page.
import type GAAuthApi from "./auth";
import { menu, searchShortcut } from "./lib/chromeCommon";

function apiBase(): string {
  return (document.body.dataset.gaApiBase || "").trim();
}

async function waitForAuth(timeoutMs = 4000): Promise<typeof GAAuthApi | null> {
  const start = performance.now();
  while (!window.GAAuth) {
    if (performance.now() - start > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
  return window.GAAuth ?? null;
}

async function account(): Promise<void> {
  const slot = document.querySelector<HTMLAnchorElement>("[data-ga-account]");
  if (!slot) return;
  const auth = await waitForAuth();
  if (!auth) return;
  let me: Awaited<ReturnType<(typeof GAAuthApi)["me"]>> = null;
  try {
    me = await auth.me(apiBase());
  } catch {
    me = null;
  }
  if (!me?.user) return;
  const a = document.createElement("a");
  a.className = "ga-account";
  a.href = "/dashboard/";
  a.innerHTML =
    '<span class="ga-account-dot" aria-hidden="true"></span>' +
    '<span class="ga-account-handle"></span>' +
    '<span class="ga-label">Dashboard →</span>';
  a.querySelector(".ga-account-handle")!.textContent = "@" + me.user.handle;
  slot.replaceWith(a);
  document.body.dataset.gaSignedIn = "1";
}

menu();
searchShortcut();
void account();
