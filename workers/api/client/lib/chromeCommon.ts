/**
 * Header behaviour shared by the full site chrome (ga-chrome.js) and the
 * consumer chrome (ga-consumer-chrome.js): the small-screen menu and the
 * ⌘K / Ctrl+K search shortcut. No wallet, no API call.
 */
export function menu(): void {
  const header = document.querySelector<HTMLElement>("[data-ga-header]");
  const btn = document.querySelector<HTMLButtonElement>("[data-ga-menu]");
  if (!header || !btn) return;
  const show = (open: boolean) => {
    header.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "Close" : "Menu";
  };
  btn.addEventListener("click", () => show(!header.classList.contains("is-open")));
  // A link can lead to a place on this page: the open menu would cover it.
  document.getElementById("ga-drawer")?.addEventListener("click", (e) => { if ((e.target as Element).closest("a")) show(false); });
}

export function searchShortcut(): void {
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      if (location.pathname.startsWith("/search/")) return;
      e.preventDefault();
      location.href = "/search/";
    }
  });
}
