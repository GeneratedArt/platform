/**
 * The leaving notice (board B2 leaving), shown before every way out to a provider: the connect
 * panel on /make/ and the Connect, Reconnect and Connect again buttons on /account/connections/.
 *
 * It names Google only when Google is where the visitor is going. Each reason follows what the
 * browser adapter really reads (googleHealth.ts), "not requested" what the server really asks
 * for (src/connect/providers/googleHealth.ts), and the steps what panel.ts does on return: the
 * list is fetched first, then one window is chosen and read.
 */
import { h } from "../consumer/api";

/** The one short name of the place the visitor is sent to. */
const PLACES: Record<string, string> = { google_health: "Google", mock: "the mock provider" };

/** Scope key → short name and why we ask for it (Google Health only: other scopes show their own label). */
const REASONS: Record<string, [string, string]> = {
  health_metrics: ["Heart rate and other body measurements", "Your artwork is drawn from heart rate. We read no other measurement."],
  sleep: ["Sleep", "Used only to find where each night begins and ends, and any clock change in it, so that your nights can be listed."],
  activity: ["Activity and workouts", "Used only to find where each workout begins and ends, so that your workouts can be listed."],
};
const COUNT = ["no", "one", "two", "three", "four"];

export interface LeavingNotice { heading: string; place: string; body: HTMLElement[]; hint: HTMLElement; aside: HTMLElement }

export function leavingNotice(p: { key: string; scopes?: { key: string; label: string }[] }, statement: string, after = "Google sends you back to this page."): LeavingNotice {
  const google = p.key === "google_health";
  const place = PLACES[p.key] ?? "the provider";
  const Place = place[0].toUpperCase() + place.slice(1);
  const scopes = p.scopes ?? [];
  const n = COUNT[scopes.length] ?? String(scopes.length);
  const step = (text: string) => h("li", {}, text);
  return {
    heading: google ? "You are leaving for Google to sign in to Fitbit or Pixel Watch." : `You are leaving for ${place}.`,
    place,
    body: [
      h("p", {}, `${Place} will ask you to sign in and to allow ${n} read ${scopes.length === 1 ? "permission" : "permissions"}:`),
      h("ul", { class: "gk-scopes", "data-leaving-scopes": "" }, ...scopes.map((s) => {
        const why = google ? REASONS[s.key] : undefined;
        return why ? h("li", {}, h("strong", {}, why[0]), h("span", { class: "ga-meta" }, "read only"), h("span", {}, why[1])) : h("li", {}, s.label);
      })),
      ...(google ? [h("p", { class: "ga-meta", "data-leaving-not-asked": "" }, "Not requested: location, write access, your profile, or access while you are away.")] : []),
      ...(statement ? [h("div", { class: "ga-notice" }, h("span", { class: "ga-label" }, "True at this step"), h("p", {}, statement))] : []),
    ],
    hint: h("p", { class: "ga-meta", "data-leaving-hint": "" }, google
      ? "Opens Google in this tab. Check that the address bar shows a google.com address before you sign in."
      : `Opens ${place} in this tab.`),
    aside: h("aside", { class: "gk-aside", "data-leaving-next": "" },
      h("p", { class: "ga-label" }, "What happens next"),
      h("ol", {},
        step(`The sign-in page of ${place} opens in this tab.`),
        step("You choose what to allow. You can allow less than we ask for."),
        step(after.replace("Google", Place)),
        step(`Your browser asks ${place} for the list of your nights and workouts. You choose one, and your browser reads only that one.`),
        step(`When the import is done, access ends and we ask ${place} to revoke it.`))),
  };
}
