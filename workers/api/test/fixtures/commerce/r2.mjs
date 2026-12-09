// Minimal in-memory R2 bucket for tests: put/get/head/delete with the
// fields the Worker reads (size, httpMetadata, customMetadata, checksums).
import { createHash } from "node:crypto";

export class R2Shim {
  constructor() {
    this.objects = new Map();
  }
  async put(key, data, opts = {}) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
    const sha = createHash("sha256").update(bytes).digest();
    this.objects.set(key, {
      bytes,
      httpMetadata: opts.httpMetadata ?? {},
      customMetadata: opts.customMetadata ?? {},
      sha: sha.buffer.slice(sha.byteOffset, sha.byteOffset + sha.byteLength),
    });
    return this.#view(key);
  }
  #view(key) {
    const o = this.objects.get(key);
    if (!o) return null;
    return { key, size: o.bytes.byteLength, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata, checksums: { sha256: o.sha } };
  }
  async head(key) {
    return this.#view(key);
  }
  async get(key) {
    const v = this.#view(key);
    if (!v) return null;
    const bytes = this.objects.get(key).bytes;
    return { ...v, body: new Response(bytes).body, arrayBuffer: async () => bytes.buffer.slice(0) };
  }
  async delete(key) {
    this.objects.delete(key);
  }
}

export const sha256hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
