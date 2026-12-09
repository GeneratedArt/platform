// Maker-side fixtures: a maker D1 with migrations 0001-0021 applied and a
// helper that issues a real `ga_session` JWT, so isolation tests can show
// that consumer and maker sessions never cross.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { D1Shim, apiDir } from "./d1.mjs";

export function freshMakerDb() {
  const db = new D1Shim();
  const dir = join(apiDir, "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    db.raw.exec(readFileSync(join(dir, f), "utf8"));
  }
  return db;
}
