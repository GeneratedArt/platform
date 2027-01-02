/**
 * Interface colours for canvases and editors, read from the page's own tokens
 * (assets/css/brand.css), so client code holds no second copy of a colour.
 * Artwork never uses these: a piece is drawn with the fixed colours of its
 * painter, or it would not redraw the same.
 */
const read = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "currentColor";
const rgb = (name: string, alpha: number): string => `rgba(${read(name)}, ${alpha})`;

export const colours = () => ({
  paper: read("--ga-paper"),
  ink: read("--ga-ink"),
  mute: read("--ga-mute"),
  rule: read("--ga-rule"),
  accent: read("--ga-accent"),
  ink_: (alpha: number) => rgb("--ga-ink-rgb", alpha),
  accent_: (alpha: number) => rgb("--ga-accent-rgb", alpha),
});
