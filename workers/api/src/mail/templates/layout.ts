// Shared mail layout (REL-110 #33). Plain text and HTML for every
// template. No image, no tracking pixel, no remote CSS or font, no link
// tracking. The HTML part is a single table-free block of inline styles so
// it reads the same in text-only clients.

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface LayoutBlock {
  // Paragraphs of plain text; escaped for HTML.
  paragraphs: string[];
  // Optional emphasised line (the sign-in code). Escaped.
  highlight?: string;
  // Sentence for people who did not ask for this mail.
  footer: string;
}

const SIGNATURE = "GeneratedArt";

export function layout(subject: string, block: LayoutBlock): RenderedMail {
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  block.paragraphs.forEach((p, i) => {
    textParts.push(p);
    htmlParts.push(`<p style="margin:0 0 16px">${escapeHtml(p)}</p>`);
    if (i === 0 && block.highlight) {
      textParts.push(block.highlight);
      htmlParts.push(
        `<p style="margin:0 0 16px;font-size:28px;letter-spacing:4px;font-family:ui-monospace,Menlo,Consolas,monospace"><strong>${escapeHtml(block.highlight)}</strong></p>`,
      );
    }
  });
  textParts.push(block.footer, `— ${SIGNATURE}`);
  htmlParts.push(
    `<p style="margin:24px 0 0;color:#555">${escapeHtml(block.footer)}</p>`,
    `<p style="margin:16px 0 0;color:#555">— ${escapeHtml(SIGNATURE)}</p>`,
  );
  const text = textParts.join("\n\n") + "\n";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:24px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#111;background:#fff">` +
    htmlParts.join("") +
    `</body></html>`;
  return { subject, text, html };
}
