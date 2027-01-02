# Self-hosted fonts (REL-202, #37)

Latin subsets, woff2, from the Fontsource npm packages `@fontsource/inter@5.3.1`,
`@fontsource/jetbrains-mono@5.3.1` and `@fontsource/space-grotesk@5.3.1`. All three families are licensed under the
SIL Open Font License 1.1; the licence texts are alongside. Served from this
origin so no page asks a third-party font host for anything (CSP `font-src 'self'`).

| File | Family | Weight |
|---|---|---|
| inter-latin-400-normal.woff2 | Inter | 400 |
| inter-latin-500-normal.woff2 | Inter | 500 |
| inter-latin-600-normal.woff2 | Inter | 600 |
| jetbrains-mono-latin-400-normal.woff2 | JetBrains Mono | 400 |
| jetbrains-mono-latin-500-normal.woff2 | JetBrains Mono | 500 |
| jetbrains-mono-latin-700-normal.woff2 | JetBrains Mono | 700 |
| space-grotesk-latin-600-normal.woff2 | Space Grotesk | 600 |
| space-grotesk-latin-700-normal.woff2 | Space Grotesk | 700 |

The `@font-face` rules are at the top of `assets/css/brand.css`.
