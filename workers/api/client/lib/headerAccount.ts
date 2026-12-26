/**
 * Wires the header account slot for one bundle (REL-107, #49). The section
 * comes from <header data-ga-section>; each bundle passes which sessions it
 * may read. Consumer pages never read /v1/me and never wait for ga-auth.
 */
import { SIGNED_IN_EVENT, SIGNED_OUT_EVENT, accountSlotState, signedOut, readConsumer, readMaker, renderSlot, signOutConsumer, type Section, type ConsumerState, type MakerState } from "./accountSlot";
import { announce } from "./a11y";
import { forgetKeepKeys } from "../consumer/keep-scope";
import { resolveApiBase } from "./apiBase";

export function headerSection(): Section {
  const s = document.querySelector<HTMLElement>("[data-ga-header]")?.dataset.gaSection;
  return s === "consumer" || s === "maker" ? s : "shared";
}

export async function headerAccount(allow: { consumer: boolean; maker: boolean }): Promise<void> {
  const section = headerSection();
  const api = resolveApiBase();
  const wantConsumer = allow.consumer && section !== "maker";
  const wantMaker = allow.maker && section !== "consumer";
  const [consumer, maker]: [ConsumerState, MakerState] = await Promise.all([
    wantConsumer ? readConsumer(api) : Promise.resolve<ConsumerState>("none"),
    wantMaker ? readMaker(api) : Promise.resolve<MakerState>(null),
  ]);
  const draw = (c: ConsumerState) => renderSlot(accountSlotState({ section, consumer: c, maker, pathname: location.pathname }), signOut);
  async function signOut() {
    const ok = await signOutConsumer(api);
    if (!ok) { announce("Sign out did not complete. Try again from your account page.", "alert"); return; }
    forgetKeepKeys();
    signedOut(); // the header redraws through its listener below; a page showing the account (S06's /account/) can listen too
    announce("Signed out.");
  }
  draw(consumer);
  // Signed out elsewhere on the page (#49): the header follows. A maker session is untouched.
  window.addEventListener(SIGNED_OUT_EVENT, () => draw("none"));
  window.addEventListener(SIGNED_IN_EVENT, () => draw("member"));
}
