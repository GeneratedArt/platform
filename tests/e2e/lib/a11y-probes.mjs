// Functions evaluated inside the page (passed to page.evaluate). Keep them
// self-contained: no closures over Node values.

/**
 * Interactive elements under `scope` (a selector) whose box is smaller than
 * 44 × 44 CSS px. Hidden elements, and links that sit inside a sentence
 * (a link whose parent block has other text), are the stated exceptions.
 */
export function smallTargets(scope) {
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=option], [role=radio], [role=switch], [tabindex]:not([tabindex="-1"])';
  const roots = scope ? [...document.querySelectorAll(scope)] : [document.body];
  const seen = new Set();
  const out = [];
  for (const root of roots) {
    for (const el of root.querySelectorAll(SEL)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.visibility === "hidden" || cs.display === "none" || r.width === 0 || r.height === 0) continue;
      if (el.closest("[hidden], [aria-hidden=true], .ga-sr, .ga-live")) continue;
      if (el.classList.contains("ga-skip")) continue;
      // input[type=range]/checkbox/radio are measured through their label
      if (el.matches("input[type=checkbox], input[type=radio]")) {
        const lab = el.closest("label") || (el.id && document.querySelector(`label[for="${el.id}"]`));
        if (lab) { const lr = lab.getBoundingClientRect(); if (lr.height >= 44 && lr.width >= 44) continue; }
      }
      if (el.tagName === "A") {
        const block = el.parentElement;
        const own = [...block.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
        if (own.length > 0 && /^(P|LI|SPAN|SMALL|DD|TD|EM|STRONG)$/.test(block.tagName)) continue;
      }
      if (r.height < 44 - 0.5 || r.width < 44 - 0.5) {
        out.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 40), text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
  }
  return out;
}
