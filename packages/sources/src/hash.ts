/**
 * Content and question hashes (Spec 01 §5.5, Q15, Q16). sha256 hex via Web Crypto, so it also runs on Workers.
 * Inputs are serialized as JSON arrays in a fixed order, so object key order never matters.
 */
import { collapse } from "./normalize";
import type { SourceJob, SourceQuestion } from "./types";

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type HashedJobFields = Pick<
  SourceJob,
  "title" | "location" | "remote" | "department" | "employmentType" | "descriptionText"
>;

/** title, location, remote, department, employmentType, descriptionText, questionSetHash. Nothing else. */
export function contentHash(job: HashedJobFields, questionSetHash: string): Promise<string> {
  return sha256Hex(
    JSON.stringify([
      job.title,
      job.location,
      job.remote,
      job.department,
      job.employmentType,
      job.descriptionText,
      questionSetHash,
    ]),
  );
}

/** Label (whitespace collapsed, case kept), field type and option labels in order. */
export function questionTextHash(
  q: Pick<SourceQuestion, "label" | "fieldType" | "options">,
): Promise<string> {
  return sha256Hex(
    JSON.stringify([collapse(q.label) ?? "", q.fieldType, q.options ? q.options.map((o) => o.label) : null]),
  );
}

/** The posting's questions in position order with their required flag; "" for no questions. */
export async function questionSetHash(items: { textHash: string; required: boolean }[]): Promise<string> {
  if (items.length === 0) return "";
  return sha256Hex(JSON.stringify(items.map((i) => [i.textHash, i.required])));
}
