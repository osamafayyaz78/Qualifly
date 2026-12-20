/**
 * English detection, code only (Spec 02 §7.1, Q21). Counts common English function words among the first 100
 * words of a description (its opening: a posting that opens in English is English, D40): at least 12 % means English; fewer than 40 words means English (too short to judge, and
 * forms on these boards are English); anything else is `other` and is skipped without an LLM call.
 *
 * One exception: a posting that announces an English version ("English version below", "English version follows",
 * as bilingual Canadian postings do) is English even when its opening is in another language. Reading the
 * whole text in chunks was tried and scored worse on language.jsonl (English boilerplate at the end of French and
 * Spanish postings).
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

export const LANGUAGE_SAMPLE_WORDS = 100;
export const LANGUAGE_MIN_WORDS = 40;
export const ENGLISH_MIN_SHARE = 0.12;
export const ENGLISH_VERSION_MARKER = /\benglish\s+version\s+(?:below|follows|to\s+follow)\b/i;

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
  if (text && ENGLISH_VERSION_MARKER.test(text)) return "en";
  const { words: n, share } = englishShare(text ?? "");
  if (n < LANGUAGE_MIN_WORDS) return "en";
  return share >= ENGLISH_MIN_SHARE ? "en" : "other";
}
