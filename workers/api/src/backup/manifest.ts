// Backup manifest, Worker-portable (REL-605 #80 part 2). Same output as
// scripts/lib/backup.mjs buildManifest() (the operator-side copy; a parity
// test keeps them equal): computed from the export text only, never a row.

const INSERT_RE = /^INSERT INTO\s+(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/;
const CREATE_RE = /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/i;
export const SKIP_TABLE = (name: string): boolean => /^(sqlite_|_cf_|d1_migrations$)/.test(name) || /_(data|idx|config|docsize|content)$/.test(name);

const nameOf = (m: RegExpExecArray): string => (m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/""/g, '"');

export interface BackupManifest {
  schema: "ga.backup-manifest.v1";
  database: string;
  environment: string;
  started_at: string;
  finished_at: string;
  bytes: number;
  sha256: string;
  tables: string[];
  table_row_counts: Record<string, number>;
}

export function exportCounts(sql: string): { counts: Record<string, number>; tables: string[] } {
  const counts: Record<string, number> = {};
  const tables: string[] = [];
  for (const line of sql.split("\n")) {
    const c = CREATE_RE.exec(line);
    if (c) {
      const t = nameOf(c);
      if (!SKIP_TABLE(t)) {
        tables.push(t);
        counts[t] ??= 0;
      }
      continue;
    }
    const m = INSERT_RE.exec(line);
    if (!m) continue;
    const t = nameOf(m);
    if (SKIP_TABLE(t)) continue;
    counts[t] = (counts[t] ?? 0) + 1;
  }
  return { counts, tables };
}

export async function buildManifest(
  bytes: Uint8Array,
  meta: { started_at: string; finished_at: string; database: string; environment: string },
): Promise<BackupManifest> {
  const { counts, tables } = exportCounts(new TextDecoder().decode(bytes));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return {
    schema: "ga.backup-manifest.v1",
    database: meta.database,
    environment: meta.environment,
    started_at: meta.started_at,
    finished_at: meta.finished_at,
    bytes: bytes.byteLength,
    sha256: [...digest].map((b) => b.toString(16).padStart(2, "0")).join(""),
    tables: tables.sort(),
    table_row_counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
  };
}
