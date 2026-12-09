// Minimal Cloudflare D1 / KV stand-ins for node --test, backed by
// node:sqlite (Node 22+). Enough of the D1 surface for the consumer
// handlers: prepare/bind/first/all/run, batch (one transaction), exec.
//
// The real binding is exercised separately by
// `scripts/consumer_migrations_check.sh` (wrangler d1 --local), so a gap
// between this shim and D1 shows up there, not in production.

import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const consumerMigrationsDir = join(apiDir, "migrations-consumer");

function normaliseArg(v) {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

class Stmt {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args) {
    return new Stmt(this.db, this.sql, args.map(normaliseArg));
  }
  _prep() {
    this.db.stats.statements += 1;
    return this.db.raw.prepare(this.sql);
  }
  async first(col) {
    const row = this._prep().get(...this.args);
    if (!row) return null;
    const plain = { ...row };
    return col ? plain[col] ?? null : plain;
  }
  async all() {
    const rows = this._prep().all(...this.args).map((r) => ({ ...r }));
    return { results: rows, success: true, meta: {} };
  }
  async raw() {
    const rows = this._prep().all(...this.args);
    return rows.map((r) => Object.values(r));
  }
  _runSync() {
    const info = this._prep().run(...this.args);
    return { success: true, results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
  async run() {
    return this._runSync();
  }
}

export class D1Shim {
  constructor() {
    this.raw = new DatabaseSync(":memory:");
    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.stats = { statements: 0 };
  }
  prepare(sql) {
    return new Stmt(this, sql);
  }
  async exec(sql) {
    this.raw.exec(sql);
    return { count: 1, duration: 0 };
  }
  async batch(stmts) {
    this.raw.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) {
        const isRead = /^\s*(SELECT|WITH)\b/i.test(s.sql) && !/\bRETURNING\b/i.test(s.sql);
        if (isRead) out.push(await s.all());
        else if (/\bRETURNING\b/i.test(s.sql)) out.push(await s.all());
        else out.push(s._runSync());
      }
      this.raw.exec("COMMIT");
      return out;
    } catch (err) {
      this.raw.exec("ROLLBACK");
      throw err;
    }
  }
  // Test helpers (not part of D1).
  q(sql, ...args) {
    return this.raw.prepare(sql).all(...args).map((r) => ({ ...r }));
  }
  count(table) {
    return Number(this.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }
}

export function migrationFiles(dir = consumerMigrationsDir) {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
}

export function applyMigrations(db, dir = consumerMigrationsDir, { upTo } = {}) {
  for (const f of migrationFiles(dir)) {
    if (upTo && f > upTo) break;
    db.raw.exec(readFileSync(join(dir, f), "utf8"));
  }
  return db;
}

export function freshConsumerDb() {
  return applyMigrations(new D1Shim());
}

export class KVShim {
  constructor() {
    this.map = new Map();
    this.ttls = new Map();
  }
  ttlOf(k) {
    return this.ttls.get(k);
  }
  async get(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  async put(k, v, opts) {
    this.map.set(k, String(v));
    if (opts?.expirationTtl !== undefined) this.ttls.set(k, opts.expirationTtl);
  }
  async delete(k) {
    this.map.delete(k);
  }
  async list({ prefix = "" } = {}) {
    return { keys: [...this.map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
  }
}
