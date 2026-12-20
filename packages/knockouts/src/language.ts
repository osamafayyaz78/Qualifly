/**
 * English detection, code only (Spec 02 §7.1, Q21). Counts common English function words among the first 400
 * words of a description: at least 12 % means English; fewer than 40 words means English (too short to judge, and
 * forms on these boards are English); anything else is `other` and is skipped without an LLM call.
 */
export type DetectedLanguage = "en" | "other";

export const ENGLISH_FUNCTION_WORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "you",
  "with",
  "to",
  "of",
  "for",
  "our",
  "we",
  "is",
  "are",
  "will",
  "in",
]);

export const LANGUAGE_SAMPLE_WORDS = 400;
export const LANGUAGE_MIN_WORDS = 40;
export const ENGLISH_MIN_SHARE = 0.12;

/** Words as runs of letters (any script) and apostrophes, lower-cased. */
export function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}][\p{L}'’]*/gu) ?? [];
}

export function englishShare(text: string): { words: number; share: number } {
  const sample = words(text).slice(0, LANGUAGE_SAMPLE_WORDS);
  if (sample.length === 0) return { words: 0, share: 0 };
  const hits = sample.filter((w) => ENGLISH_FUNCTION_WORDS.has(w)).length;
  return { words: sample.length, share: hits / sample.length };
}

export function detectLanguage(text: string | null | undefined): DetectedLanguage {
  const { words: n, share } = englishShare(text ?? "");
  if (n < LANGUAGE_MIN_WORDS) return "en";
  return share >= ENGLISH_MIN_SHARE ? "en" : "other";
}
