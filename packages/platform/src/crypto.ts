import { AppError } from "@qualifly/core";

/**
 * AES-256-GCM via Web Crypto (same on Workers and Node). Token format:
 *   "v{keyVersion}." + base64url(iv[12] || ciphertext || tag[16])
 * The version marker lets keys rotate without breaking stored data.
 */
export interface Crypto {
  encrypt(plaintext: string): Promise<string>;
  decrypt(token: string): Promise<string>;
}

export interface KeySpec {
  version: number;
  /** 32 random bytes, base64. */
  keyBase64: string;
}

const IV_BYTES = 12;

export function createCrypto(opts: { current: KeySpec; previous?: KeySpec[] }): Crypto {
  const specs = [opts.current, ...(opts.previous ?? [])];
  const keys = new Map<number, Promise<CryptoKey>>();
  for (const s of specs) keys.set(s.version, importKey(s.keyBase64));

  const keyFor = (version: number): Promise<CryptoKey> => {
    const k = keys.get(version);
    if (!k) throw new AppError("CONFIG_INVALID", `No encryption key for version ${version}`, 500);
    return k;
  };

  return {
    async encrypt(plaintext) {
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const key = await keyFor(opts.current.version);
      const ct = new Uint8Array(
        await globalThis.crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          key,
          new TextEncoder().encode(plaintext),
        ),
      );
      const out = new Uint8Array(iv.length + ct.length);
      out.set(iv, 0);
      out.set(ct, iv.length);
      return `v${opts.current.version}.${toBase64Url(out)}`;
    },

    async decrypt(token) {
      const match = /^v(\d+)\.([A-Za-z0-9_-]+)$/.exec(token);
      if (!match) throw new Error("Malformed encrypted token");
      const key = await keyFor(Number(match[1]));
      const bytes = fromBase64Url(match[2] as string);
      if (bytes.length <= IV_BYTES + 16) throw new Error("Malformed encrypted token");
      const iv = bytes.slice(0, IV_BYTES);
      const ct = bytes.slice(IV_BYTES);
      // Throws on any tampering (GCM authentication), never returns partial plaintext.
      const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
      return new TextDecoder().decode(pt);
    },
  };
}

async function importKey(keyBase64: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(keyBase64), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new AppError("CONFIG_INVALID", "Encryption key must be 32 bytes", 500);
  return globalThis.crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
