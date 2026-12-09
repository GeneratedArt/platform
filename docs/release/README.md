# Release registers

Documents for the release plan (#101). Not published on the site (`_config.yml` excludes `docs/release`).

## Provider capability matrix (REL-201, #28)

- Source: `provider-matrix.json` (schema in `schemas/provider-matrix.schema.json`). Rendered table: `provider-matrix.md`, which is generated. Do not edit it by hand.
- To change a cell: edit the JSON, add a `change_log` entry to that provider, update `last_verified` and `verified_by` if you re-read a source, bump `matrix_version`, then run:

  ```bash
  node scripts/render_provider_matrix.mjs
  node --test scripts/test/*.test.mjs
  node scripts/check_provider_matrix.mjs
  ```

- Grades: A means a first-party source was read directly. B means search excerpts, or a page read only in part. C means recall or inference. An A or B cell must cite at least one entry in `references`. A C cell may cite none. The renderer starts every B and C cell with `Unconfirmed:`.
- Each reference records the date its link was last checked and whether this project's CI session could reach it. A reachable link is not evidence on its own. Re-grading is REL-004a (#25).
- Staleness: once `docs/release/decisions.json` (REL-004b, #26) records D1 as `signed`, the check fails if the row for D1's provider was verified more than `stale_after_days` (60) days ago. A signed D1 or D2 also needs `reviewed_by_owner` on its row, at the signed `matrix_version`, and every later edit to that row needs a `change_log` entry.
- Path classes are kept distinct in the product and in this matrix: `demo`, `import`, `invite_only`, `verified_live`.
