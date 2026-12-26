/**
 * ga-connect.js — the /connect/ maker sign-in page (REL-607b, #98): wait for
 * the wallet bundle (ga-auth.js, window.GAAuth), show who is signed in,
 * connect and sign out. The session itself is never printed.
 */

interface AuthUser { handle: string; address?: string }
interface GAAuthApi {
  me(apiBase: string): Promise<{ user: AuthUser } | null>;
  connect(o: { apiBase: string }): Promise<{ user: AuthUser }>;
  logout(apiBase: string): Promise<unknown>;
}

function auth(): GAAuthApi | undefined {
  return (window as unknown as { GAAuth?: GAAuthApi }).GAAuth;
}

/** What went wrong, in words; client/auth.ts and the wallet throw codes. */
function failure(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : "";
  if (message === "no_wallet_detected") return "Sign-in failed. No wallet was found in this browser. Add one or open this page in your wallet's browser, then try again.";
  if (code === 4001 || (err as { name?: unknown } | null)?.name === "UserRejectedRequestError") return "Sign-in failed. The request was declined in the wallet. Nothing was signed.";
  return "Sign-in failed. You are not signed in. Try again in a moment.";
}

function start(): void {
  const apiBase = (window as Window & { GA_API_BASE?: string }).GA_API_BASE || "/api";
  const statusEl = document.getElementById("ga-connect-status");
  const connectBtn = document.getElementById("ga-connect-btn") as HTMLButtonElement | null;
  const logoutBtn = document.getElementById("ga-logout-btn") as HTMLButtonElement | null;
  const dashboard = document.getElementById("ga-connect-dashboard");
  if (!statusEl || !connectBtn || !logoutBtn || !dashboard) return;

  const showStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
    statusEl.className = "ga-notice" + (kind ? ` ga-notice--${kind}` : "");
    statusEl.hidden = false;
    statusEl.textContent = text;
  };
  const show = (user: AuthUser | null) => {
    connectBtn.hidden = !!user;
    logoutBtn.hidden = dashboard.hidden = !user;
    if (user) showStatus("ok", `Signed in as ${user.handle}${user.address ? ` (${user.address})` : ""}`);
  };

  const refreshSession = () => {
    const a = auth();
    if (!a) { setTimeout(refreshSession, 50); return; }
    a.me(apiBase).then((me) => { if (me) show(me.user); }).catch(() => { /* not signed in yet */ });
  };

  connectBtn.addEventListener("click", () => {
    if (connectBtn.getAttribute("aria-disabled") === "true") return;
    const a = auth();
    if (!a) { showStatus("warn", "The page is still loading. Try again in a moment."); return; }
    showStatus("", "Waiting for your wallet. Approve the sign-in message in your wallet. Nothing is charged.");
    connectBtn.setAttribute("aria-disabled", "true");
    a.connect({ apiBase }).then((res) => {
      show(res.user);
      statusEl.focus(); // the button that had focus is gone
    }).catch((err: unknown) => showStatus("err", failure(err)))
      .finally(() => connectBtn.removeAttribute("aria-disabled"));
  });

  logoutBtn.addEventListener("click", () => {
    void auth()?.logout(apiBase).then(() => {
      show(null);
      showStatus("", "Signed out.");
      connectBtn.focus();
    }, () => showStatus("err", "Sign out did not complete. You are still signed in. Try again."));
  });

  refreshSession();
}

start();
