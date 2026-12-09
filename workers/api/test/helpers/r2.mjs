// In-memory R2 bucket for consumer tests (put/get/head/delete/list), with
// fault injection: `failNext("put"|"delete"|"get", n = 1)` makes the next
// n calls of that kind throw.
export class R2Shim {
  constructor() { this.objects = new Map(); this.faults = { put: 0, delete: 0, get: 0 }; this.calls = []; }
  failNext(kind, n = 1) { this.faults[kind] += n; }
  #maybeFail(kind) { if (this.faults[kind] > 0) { this.faults[kind]--; throw new Error(`injected R2 ${kind} failure`); } }
  async put(key, value, opts = {}) {
    this.calls.push(["put", key]);
    this.#maybeFail("put");
    let bytes;
    if (typeof value === "string") bytes = new TextEncoder().encode(value);
    else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value.slice(0));
    else bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    this.objects.set(key, { bytes, httpMetadata: opts.httpMetadata ?? {}, uploaded: new Date() });
    return { key, size: bytes.length };
  }
  #obj(key) {
    const o = this.objects.get(key);
    if (!o) return null;
    const bytes = o.bytes;
    return {
      key, size: bytes.length, httpMetadata: o.httpMetadata,
      body: new Blob([bytes]).stream(),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      text: async () => new TextDecoder().decode(bytes),
    };
  }
  async get(key) { this.calls.push(["get", key]); this.#maybeFail("get"); return this.#obj(key); }
  async head(key) { const o = this.#obj(key); return o ? { key, size: o.size } : null; }
  async delete(keys) {
    this.calls.push(["delete", keys]);
    this.#maybeFail("delete");
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }
  async list({ prefix = "", cursor, limit = 1000 } = {}) {
    const all = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const truncated = start + limit < all.length;
    return { objects: page.map((key) => ({ key, size: this.objects.get(key).bytes.length })), truncated, cursor: truncated ? String(start + limit) : undefined };
  }
  keys(prefix = "") { return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort(); }
}
