/**
 * Apple export limits and the "too large for this phone" decision (REL-209b, #75).
 *
 * The figures are proposals: #30's decision section (owner run) sets the limits to state on a
 * computer and on a phone, and the manual iPhone run with the 1.5 GB synthetic file for gate
 * G4 confirms the phone one. Until then they are written here once and stated on the page.
 */
const GB = 1024 * 1024 * 1024;

export const APPLE_LIMITS = { computer: 8 * GB, phone: 2 * GB } as const;

/** sessionStorage key set while a parse runs; found on load, it means the tab died mid-parse. */
export const INFLIGHT_KEY = "ga.apple.inflight";

export type AppleEntryState = "ready" | "applelarge";

export interface AppleEntryInput {
  size: number;
  phone: boolean;
  /** sessionStorage[INFLIGHT_KEY] as found on load (only "1" or null; no file detail). */
  inflight: string | null;
}

/**
 * applelarge at once for a file over the device's limit, and after a reload that interrupted
 * a parse (the Worker or the tab was killed, which is how iOS ends a tab short of memory).
 */
export function appleEntryState(i: AppleEntryInput): AppleEntryState {
  if (i.inflight === "1") return "applelarge";
  return i.size > (i.phone ? APPLE_LIMITS.phone : APPLE_LIMITS.computer) ? "applelarge" : "ready";
}

export const gbText = (b: number) => `${Math.round((b / GB) * 10) / 10} GB`;

export const APPLE_COPY = {
  applelarge: {
    heading: "This export is too large for this phone.",
    body: (phone: boolean) =>
      `${phone ? "On a phone we read exports up to " + gbText(APPLE_LIMITS.phone) : "On a computer we read exports up to " + gbText(APPLE_LIMITS.computer)}. Nothing was uploaded and nothing was kept.`,
    actions: ["Open this page on a computer and import the export there", "Export one window from another app as CSV and import that"],
  },
  unreadable: {
    heading: "We could not read this export.",
    body: "The archive is incomplete or is not a Health export. Nothing was uploaded and nothing was kept.",
    actions: ["Export again from the Health app, then choose the new file"],
  },
  nosignal: {
    heading: "No heart rate or sleep in this export.",
    body: "The export has no heart-rate or sleep records, so there is nothing to draw from.",
    actions: ["Import a CSV with heart rate instead"],
  },
} as const;
