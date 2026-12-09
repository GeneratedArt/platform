/**
 * Text descriptions of artworks (REL-602, #38; critic privacy finding 13).
 *
 * A description states visual form from the style and colour names from the
 * palette only. It never contains a metric, a value, a time, a duration, a
 * device or a provider, so it is safe as visible text, `alt` and
 * `aria-label`, and in a screenshot or a shared link preview. `assertSafe`
 * enforces that rule and the unit test runs it over every style.
 */

export interface Hue { h: number; s?: number; l?: number }

/** One sentence of visual form per style id (moment styles and painters). */
const FORM: Record<string, string> = {
  // painters driven by the visitor's own series
  flow: "Long flowing strokes cross the frame; busy stretches fill with colour and quiet ones leave the paper bare",
  pigment: "Layered translucent washes overlap in soft-edged shapes, darker where they stack",
  diffuse: "Soft round fields of colour blur into each other across pale paper",
  light: "Small points and halos of light drift over a pale ground",
  geo: "A grid of cut square tiles, some filled with colour and some left as paper",
  type: "Columns of mono numerals set in rows, some in colour and some faint, like a printed table",
  // the six example moments
  marathon: "One long river of light winds across the frame, with small sparks scattered along it",
  sleepless: "A broad arc is drawn in layered bands that break apart in places, like a fractured clock face",
  wedding: "Translucent petals open from the centre in a radial bloom",
  himalaya: "Ridged contour lines climb the frame into white, with one thin red thread running through them",
  dive: "A vertical column of light fades from bright at the top to dark at the bottom, with one shape turning inside it",
  stage: "Ribbons of light curl through a spotlight on a dark ground, phrase after phrase",
};

const MOMENT_COLOURS: Record<string, string[]> = {
  marathon: ["ember orange", "violet"],
  sleepless: ["indigo", "pale blue", "electric blue"],
  wedding: ["rose", "gold", "cream"],
  himalaya: ["ice blue", "white", "slate grey", "red"],
  dive: ["aquamarine", "deep blue-black"],
  stage: ["gold", "near-black", "magenta"],
};

/** A plain colour name for a hue angle (and optional lightness). */
export function hueName(p: Hue): string {
  const h = ((p.h % 360) + 360) % 360;
  const dark = p.l != null && p.l < 32;
  const name =
    h < 15 ? "red" : h < 40 ? "orange" : h < 55 ? "amber" : h < 70 ? "yellow" : h < 95 ? "yellow-green" :
    h < 150 ? "green" : h < 175 ? "teal" : h < 200 ? "cyan" : h < 235 ? "blue" : h < 265 ? "indigo" :
    h < 290 ? "violet" : h < 320 ? "magenta" : h < 345 ? "pink" : "red";
  return dark ? "deep " + name : name;
}

function list(names: string[]): string {
  const u = [...new Set(names)].slice(0, 4);
  return u.length <= 1 ? u.join("") : u.slice(0, -1).join(", ") + " and " + u[u.length - 1];
}

/**
 * Two plain sentences: what the piece looks like, then its colours.
 * `palette` is the painter's palette (hue angles) for own-data styles; the
 * example moments use their fixed colour names.
 */
export function describeArtwork(style: string, palette?: Hue[] | null): string {
  const form = FORM[style] || "An abstract composition of strokes and fields of colour on pale paper";
  const colours = palette && palette.length ? palette.map(hueName) : MOMENT_COLOURS[style] || [];
  const text = colours.length ? `${form}. Colours: ${list(colours)} on pale paper.` : `${form}.`;
  assertSafe(text);
  return text;
}

/** Words and patterns a description must never contain. */
export const FORBIDDEN = /\d|bpm|heart|pulse|sleep|hour|minute|second|step count|pace|oxygen|altitude|depth|device|watch|garmin|apple|google|fitbit|oura|whoop|\b(am|pm)\b|:\d/i;

export function assertSafe(text: string): void {
  if (FORBIDDEN.test(text)) throw new Error("artwork description contains a forbidden term");
}

export const DESCRIBED_STYLES = Object.keys(FORM);
