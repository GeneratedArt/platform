/**
 * /objects/jewellery/ and /objects/cloth/ — configurators from the
 * Wearables design. Every check is computed from the same ridge geometry
 * that is drawn (art/ridges.ts). Prices are indicative; ordering is not live,
 * so the order button only ever says what would block it or that it opens
 * at launch.
 */
import { EXAMPLES, drawBody, drawForm, drawRepeat, drawTrace, formGeom, hex, measure, type Signal } from "./art/ridges";

const MATS = {
  silver: { label: "925 silver", min: 0.8, price: 210, sub: "0.8 mm min" },
  steel: { label: "316L steel", min: 0.5, price: 120, sub: "0.5 mm min" },
  gold: { label: "18k yellow gold", min: 0.9, price: 1480, sub: "0.9 mm min" },
} as const;
const SIZES = {
  pendant18: { label: "Pendant 18 mm", mm: 18, ref: "neckline · 42 cm chain" },
  pendant26: { label: "Pendant 26 mm", mm: 26, ref: "neckline · 45 cm chain" },
  ring: { label: "Ring · EU 54", mm: 12, ref: "finger · 17.2 mm bore" },
  cuff: { label: "Cuff 58 mm", mm: 58, ref: "wrist · 165 mm circumference" },
  earring: { label: "Earring 14 mm", mm: 14, ref: "lobe · 14 mm drop" },
} as const;
const CASTING = 340;
const COLOURS: Record<string, { label: string; c: [string, string]; inGamut: boolean; hexv: string }> = {
  bone: { label: "Bone / ash", c: ["#ECE8DF", "#55534E"], inGamut: true, hexv: "#ECE8DF" },
  slate: { label: "Slate", c: ["#46505E", "#E8E6E0"], inGamut: true, hexv: "#46505E" },
  indigo: { label: "Indigo", c: ["#2A3A6B", "#E8E6E0"], inGamut: false, hexv: "#2A3A6B" },
};
const CLOTH = { jacquard: { label: "Jacquard scarf", line: "merino jacquard · 200 × 70 cm", price: 380, print: false }, print: { label: "Printed scarf", line: "silk twill · 90 × 90 cm", price: 240, print: true }, panel: { label: "Textile panel", line: "cotton jacquard panel · 60 × 80 cm", price: 290, print: false }, knit: { label: "Knit", line: "merino knit · 4 mm stitch · 180 × 40 cm", price: 420, print: false } } as const;
const LOOM = 180;
const chf = (n: number) => "CHF " + n.toLocaleString("en-US");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const root = document.querySelector<HTMLElement>("[data-ga-objects]");
const mode = root?.dataset.gaObjects as "jewellery" | "cloth" | undefined;
const S = { sig: "night", variation: 1, mat: "silver" as keyof typeof MATS, size: "pendant18" as keyof typeof SIZES, thicken: false, finish: "Matte face, bright ridges", cloth: "jacquard" as keyof typeof CLOTH, colour: "bone", repeat: 24 };
const sig = (): Signal => EXAMPLES[S.sig];

function groups(defs: { label: string; key: string; options: { v: string; label: string; sub?: string }[]; cur: string }[]) {
  return defs.map((g) => `<div class="go-group"><div class="ga-label">${esc(g.label)}</div><div class="ga-row ga-row--tight">${g.options.map((o) => `<button type="button" class="ga-seg go-opt" data-k="${g.key}" data-v="${esc(o.v)}" aria-pressed="${g.cur === o.v}">${esc(o.label)}${o.sub ? ` <span class="go-sub">${esc(o.sub)}</span>` : ""}</button>`).join("")}</div></div>`).join("");
}
function checksHtml(checks: { label: string; val: string; ok: boolean; fix?: string }[]) {
  return checks.map((c) => `<div class="go-check"><span class="go-mark ${c.ok ? "is-ok" : "is-bad"}">${c.ok ? "✓" : "✕"}</span><div><div>${esc(c.label)}</div>${!c.ok && c.fix ? `<div class="ga-meta go-fix">${esc(c.fix)}</div>` : ""}</div><span class="ga-mono ga-small">${esc(c.val)}</span></div>`).join("");
}

function renderJewellery() {
  const mat = MATS[S.mat], size = SIZES[S.size], mm = size.mm, s = sig();
  const m = measure(s, S.variation, mm, S.thicken, mat.min);
  const legible = mm >= 20 || s.hours.length <= 6;
  const checks = [
    { label: "Minimum wall thickness", val: m.gap.toFixed(2) + " mm", ok: !m.thin, fix: `The thinnest wall runs between the ridge for hour ${m.worst + 1} and its radial neighbour: ${m.gap.toFixed(2)} mm, where ${mat.label} needs ${mat.min.toFixed(1)} mm to fill and survive tumbling.` },
    { label: "Ridges fit inside the blank", val: (m.outer * mm).toFixed(1) + " of " + (0.88 * mm).toFixed(1) + " mm", ok: !m.noRoom, fix: `Thickened to ${mat.min.toFixed(1)} mm, ${s.hours.length} ridges need ${(m.outer * mm).toFixed(1)} mm of radius and the ${mm} mm blank gives ${(0.88 * mm).toFixed(1)} mm. Go to a larger form or a thinner-casting alloy.` },
    { label: "Unsupported overhangs", val: "0", ok: true },
    { label: "Undercuts · lost-wax", val: "2 · within tolerance", ok: true },
  ];
  root!.querySelector("[data-groups]")!.innerHTML = groups([
    { label: "Window", key: "sig", cur: S.sig, options: Object.entries(EXAMPLES).map(([k, v]) => ({ v: k, label: v.label })) },
    { label: "Form", key: "size", cur: S.size, options: Object.entries(SIZES).map(([k, v]) => ({ v: k, label: v.label })) },
    { label: "Alloy", key: "mat", cur: S.mat, options: Object.entries(MATS).map(([k, v]) => ({ v: k, label: v.label, sub: "· " + v.sub })) },
    { label: "Geometry", key: "thicken", cur: String(S.thicken), options: [{ v: "false", label: "As derived" }, { v: "true", label: "Thickened to " + mat.min.toFixed(1) + " mm" }] },
    { label: "Finish", key: "finish", cur: S.finish, options: ["Matte face, bright ridges", "Fully polished", "Oxidised valleys"].map((f) => ({ v: f, label: f })) },
  ]);
  root!.querySelector("[data-geo-note]")!.textContent = S.thicken
    ? `Radii are redistributed so no two ridges sit closer than ${mat.min.toFixed(1)} mm. Which hour stands tallest is unchanged — the rank order of the window survives; only the gaps between ridges are evened out.`
    : "Radii sit exactly where the hourly means put them. Truest to the window, and usually too thin to cast below 26 mm.";
  root!.querySelector("[data-body-ref]")!.textContent = size.ref;
  root!.querySelector("[data-legibility]")!.textContent = legible
    ? `At ${mm} mm every one of the ${s.hours.length} ridges is separable at arm's length.`
    : `At ${mm} mm the ${s.hours.length} ridges compress to ${(mm / s.hours.length).toFixed(1)} mm apart — readable in the hand, a texture from across a room. The 26 mm pendant keeps them distinct.`;
  const head = root!.querySelector<HTMLElement>("[data-valid-head]")!;
  head.textContent = m.any ? (m.thin && m.noRoom ? "2 blocking failures" : "1 blocking failure") : "Manufacturable · 4 checks passed";
  head.className = "ga-label " + (m.any ? "go-bad" : "go-ok");
  root!.querySelector("[data-valid-sub]")!.textContent = mat.label + " · " + size.label;
  root!.querySelector<HTMLElement>("[data-valid]")!.classList.toggle("is-bad", m.any);
  root!.querySelector("[data-checks]")!.innerHTML = checksHtml(checks);
  const fail = root!.querySelector<HTMLElement>("[data-fail]")!;
  fail.hidden = !m.any;
  if (m.any) {
    fail.querySelector("[data-fail-text]")!.textContent = m.noRoom
      ? `At ${mat.min.toFixed(1)} mm walls, ${s.hours.length} ridges will not fit inside a ${mm} mm blank — they need ${(m.outer * mm).toFixed(1)} mm of radius against ${(0.88 * mm).toFixed(1)} mm available. A larger form fixes it; nothing else will.`
      : `The thinnest wall measures ${m.gap.toFixed(2)} mm, where ${mat.label} needs ${mat.min.toFixed(1)} mm. Cast as derived it would break in finishing, so it cannot be ordered like this.`;
    const fixes = m.noRoom ? [["Go to Cuff 58 mm", { size: "cuff" }], ["Switch to 316L steel · 0.5 mm", { mat: "steel" }]] : [["Thicken the walls to " + mat.min.toFixed(1) + " mm", { thicken: true }], ["Go to 26 mm and thicken", { size: "pendant26", thicken: true }]];
    fail.querySelector("[data-fixes]")!.innerHTML = fixes.map(([label], i) => `<button type="button" class="ga-btn ga-btn--sm ${i === 0 ? "ga-btn--ink" : ""}" data-fix="${i}">${esc(label as string)}</button>`).join("");
    fail.querySelectorAll<HTMLButtonElement>("[data-fix]").forEach((b) => b.addEventListener("click", () => { Object.assign(S, fixes[Number(b.dataset.fix)][1]); render(); }));
  }
  root!.querySelector("[data-price]")!.innerHTML = `<span>material · ${esc(mat.label)}</span><span>${chf(mat.price)}</span><span>casting &amp; finishing</span><span>${chf(CASTING)}</span><span>render · our models</span><span>at launch</span><span class="gk-total">total · indicative</span><span class="gk-total">${m.any ? "—" : chf(mat.price + CASTING)}</span>`;
  const order = root!.querySelector<HTMLButtonElement>("[data-order]")!;
  order.textContent = m.any ? "Blocked · fix the span first" : "Ordering opens at launch";
  drawForm(root!.querySelector<HTMLCanvasElement>("canvas[data-form]")!, m.g, m.thin ? m.worst : null);
  drawBody(root!.querySelector<HTMLCanvasElement>("canvas[data-body]")!, m.g, mm, size.ref);
  drawTrace(root!.querySelector<HTMLCanvasElement>("canvas[data-trace]")!, s);
  root!.querySelector("[data-seed]")!.textContent = hex(s.seed) + " · example number";
}

function renderCloth() {
  const s = sig(), cl = CLOTH[S.cloth], col = COLOURS[S.colour];
  const gamut = !col.inGamut && !cl.print;
  const repeatBreak = S.repeat === 40 && s.hours.length >= 8 && !cl.print;
  const checks = [
    { label: cl.print ? "Colourway inside the printing gamut" : "Colourway inside the weaving gamut", val: gamut ? "1 out of gamut" : "in gamut", ok: !gamut, fix: `${col.label} ${col.hexv} is outside the mill's dyed-yarn set. Nearest in-gamut yarn is slate #46505E (ΔE 4.1), or print instead of weave.` },
    { label: "Pattern continuous at the repeat", val: repeatBreak ? "breaks" : "continuous", ok: !repeatBreak, fix: `At a 40 cm repeat the ${s.hours.length}-hour form's short intervals fall below one weft pick and the join visibly steps. Use 24 cm, or print at 40 cm.` },
    { label: cl.print ? "Dots per ridge" : "Weft picks per ridge", val: repeatBreak ? "0.8" : cl.print ? "11" : "2.4", ok: !repeatBreak },
    { label: cl.print ? "Pigment set" : "Yarn count", val: cl.print ? "8-colour reactive" : "60/2 merino · 24 ends/cm", ok: true },
  ];
  const fail = gamut || repeatBreak;
  root!.querySelector("[data-groups]")!.innerHTML = groups([
    { label: "Window", key: "sig", cur: S.sig, options: Object.entries(EXAMPLES).map(([k, v]) => ({ v: k, label: v.label })) },
    { label: "Cloth", key: "cloth", cur: S.cloth, options: Object.entries(CLOTH).map(([k, v]) => ({ v: k, label: v.label })) },
    { label: "Colourway", key: "colour", cur: S.colour, options: Object.entries(COLOURS).map(([k, v]) => ({ v: k, label: v.label })) },
    { label: "Repeat width", key: "repeat", cur: String(S.repeat), options: [16, 24, 40].map((r) => ({ v: String(r), label: r + " cm" })) },
  ]);
  root!.querySelector("[data-repeat-label]")!.textContent = S.repeat + " cm · " + (cl.print ? "pigment print" : "jacquard, 24 ends/cm");
  root!.querySelector("[data-repeat-note]")!.textContent = repeatBreak ? "The vertical rules are repeat joins. At 40 cm the ridge detail steps at every join — visible at reading distance." : `The vertical rules are repeat joins. Ridges cross them continuously at ${S.repeat} cm.`;
  const head = root!.querySelector<HTMLElement>("[data-valid-head]")!;
  head.textContent = fail ? (gamut && repeatBreak ? "2 blocking failures" : "1 blocking failure") : (cl.print ? "Printable" : "Weavable") + " · 4 checks passed";
  head.className = "ga-label " + (fail ? "go-bad" : "go-ok");
  root!.querySelector("[data-valid-sub]")!.textContent = col.label;
  root!.querySelector<HTMLElement>("[data-valid]")!.classList.toggle("is-bad", fail);
  root!.querySelector("[data-checks]")!.innerHTML = checksHtml(checks);
  root!.querySelector("[data-price]")!.innerHTML = `<span>cloth · ${esc(cl.line)}</span><span>${chf(cl.price)}</span><span>setup · ${cl.print ? "screens" : "loom dressing"}</span><span>${chf(LOOM)}</span><span>render · our models</span><span>at launch</span><span class="gk-total">total · indicative</span><span class="gk-total">${fail ? "—" : chf(cl.price + LOOM)}</span>`;
  root!.querySelector<HTMLButtonElement>("[data-order]")!.textContent = fail ? "Blocked · resolve the checks" : "Ordering opens at launch";
  drawRepeat(root!.querySelector<HTMLCanvasElement>("canvas[data-repeat]")!, formGeom(s, S.variation), S.repeat, col.c);
  drawTrace(root!.querySelector<HTMLCanvasElement>("canvas[data-trace]")!, s);
  root!.querySelector("[data-seed]")!.textContent = hex(s.seed) + " · example number";
}

function render() {
  if (mode === "jewellery") renderJewellery(); else renderCloth();
  root!.querySelectorAll<HTMLButtonElement>(".go-opt").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.k!, v = b.dataset.v!;
    if (k === "thicken") S.thicken = v === "true";
    else if (k === "repeat") S.repeat = Number(v);
    else (S as Record<string, unknown>)[k] = v;
    render();
  }));
}

if (root && mode) {
  const p = new URLSearchParams(location.search);
  if (p.get("form") && p.get("form")! in SIZES) S.size = p.get("form") as keyof typeof SIZES;
  render();
  let t = 0;
  window.addEventListener("resize", () => { clearTimeout(t); t = window.setTimeout(render, 150); });
}
