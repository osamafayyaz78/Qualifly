import { v7 as uuidv7 } from "uuid";

/** UUIDv7 primary key: generated in code, sorted by creation time, safe to show in URLs. */
export function newId(): string {
  return uuidv7();
}

const SHORT_ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // no 0/o/1/l to avoid confusion

/** 8-character id for public posting URLs. */
export function newShortId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += SHORT_ID_ALPHABET[b % SHORT_ID_ALPHABET.length];
  return out;
}

/** Lowercase URL slug: letters, digits and single dashes. */
export function slugify(text: string, maxLength = 80): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}
