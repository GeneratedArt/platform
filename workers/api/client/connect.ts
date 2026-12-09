/**
 * ga-connect.js — the /connect/ maker sign-in page (REL-607b, #98). Moved out
 * of an inline <script> unchanged in behaviour: wait for the wallet bundle
 * (ga-auth.js, window.GAAuth), show the current session, connect and sign out.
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

function start(): void {
  const apiBase = (window as Window & { GA_API_BASE?: string }).GA_API_BASE || "/api";
  const statusEl = document.getElementById("ga-connect-status");
  const resultEl = document.getElementById("ga-connect-result");
  const connectBtn = document.getElementById("ga-connect-btn");
  const logoutBtn = document.getElementById("ga-logout-btn");
  if (!statusEl || !resultEl || !connectBtn || !logoutBtn) return;

  const showStatus = (kind: string, text: string) => {
    statusEl.className = "alert alert-" + kind;
    statusEl.textContent = text;
    statusEl.classList.remove("d-none");
  };
  const showResult = (payload: unknown) => {
    resultEl.textContent = JSON.stringify(payload, null, 2);
    resultEl.classList.remove("d-none");
  };
  const signedIn = () => { connectBtn.classList.add("d-none"); logoutBtn.classList.remove("d-none"); };

  const refreshSession = () => {
    const a = auth();
    if (!a) { setTimeout(refreshSession, 50); return; }
    a.me(apiBase).then((me) => {
      if (me) {
        showStatus("success", "Signed in as " + me.user.handle + " (" + me.user.address + ")");
        showResult(me);
        signedIn();
      }
    }).catch(() => { /* not signed in yet */ });
  };

  connectBtn.addEventListener("click", () => {
    const a = auth();
    if (!a) { showStatus("warning", "Auth bundle still loading — try again in a moment."); return; }
    showStatus("info", "Requesting wallet signature…");
    a.connect({ apiBase }).then((res) => {
      showStatus("success", "Signed in as " + res.user.handle);
      showResult(res);
      signedIn();
    }).catch((err: unknown) => {
      showStatus("danger", "Sign-in failed: " + (err instanceof Error ? err.message : String(err)));
    });
  });

  logoutBtn.addEventListener("click", () => {
    auth()?.logout(apiBase).then(() => {
      showStatus("info", "Signed out.");
      resultEl.classList.add("d-none");
      logoutBtn.classList.add("d-none");
      connectBtn.classList.remove("d-none");
    });
  });

  refreshSession();
}

start();
