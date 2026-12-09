// A software WebAuthn authenticator for tests: P-256 / ES256, "none"
// attestation, real CBOR and DER, so @simplewebauthn/server verifies real
// signatures. Synthetic keys only; nothing is persisted.
import { webcrypto, createHash, randomBytes } from "node:crypto";

const b64u = (b) => Buffer.from(b).toString("base64url");
const sha256 = (b) => createHash("sha256").update(b).digest();

function cborHead(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
export function cbor(v) {
  if (typeof v === "number") return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (typeof v === "string") {
    const s = Buffer.from(v, "utf8");
    return Buffer.concat([cborHead(3, s.length), s]);
  }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.concat([cborHead(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([cborHead(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  if (typeof v === "object") return cbor(new Map(Object.entries(v)));
  throw new Error("cbor: unsupported");
}

function derInt(b) {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let x = b.subarray(i);
  if (x[0] & 0x80) x = Buffer.concat([Buffer.from([0]), x]);
  return Buffer.concat([Buffer.from([0x02, x.length]), x]);
}
function rawToDer(raw) {
  const r = derInt(Buffer.from(raw.subarray(0, 32)));
  const s = derInt(Buffer.from(raw.subarray(32)));
  return Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s]);
}

export async function newAuthenticator({ rpId = "generatedart.com", origin = "https://generatedart.com" } = {}) {
  const kp = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", kp.publicKey);
  const credId = randomBytes(32);
  const id = b64u(credId);
  let counter = 0;
  let userHandle = null;
  const rpIdHash = sha256(Buffer.from(rpId));
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0);
    return b;
  };

  return {
    id,
    // Public key coordinates (base64url), for leak scans.
    publicKey: { x: jwk.x, y: jwk.y },
    get counter() {
      return counter;
    },
    async create(options, opts = {}) {
      userHandle = options.user?.id ?? null;
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
      const len = Buffer.from([credId.length >> 8, credId.length & 255]);
      const authData = Buffer.concat([rpIdHash, Buffer.from([0x45]), u32(counter), Buffer.alloc(16), len, credId, cose]);
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opts.challenge ?? options.challenge, origin: opts.origin ?? origin, crossOrigin: false }));
      const attestationObject = cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
      return {
        id,
        rawId: id,
        type: "public-key",
        response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
    async get(options, opts = {}) {
      counter = opts.counter ?? counter + 1;
      const authData = Buffer.concat([rpIdHash, Buffer.from([0x05]), u32(counter)]);
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: opts.origin ?? origin, crossOrigin: false }));
      const signed = Buffer.concat([authData, sha256(clientDataJSON)]);
      let sig = rawToDer(Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, signed)));
      if (opts.badSignature) sig = Buffer.from(sig.map((x, i) => (i === sig.length - 1 ? x ^ 1 : x)));
      return {
        id: opts.id ?? id,
        rawId: opts.id ?? id,
        type: "public-key",
        response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: userHandle ?? undefined },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
  };
}
