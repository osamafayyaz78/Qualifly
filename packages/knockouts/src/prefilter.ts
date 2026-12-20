/**
 * Description sentence pre-filter (Spec 02 §7.5 step 1, Q4), code only. Splits a description into lines and lines
 * into sentences, and keeps the sentences that may state a hard requirement. At most 60 sentences and 6,000
 * characters are kept (first ones win). The eval measures what it misses (pre-filter recall, §8.2).
 */
import { LANGUAGE_ENGLISH_NAMES } from "./places";

export const PREFILTER_MAX_SENTENCES = 60;
export const PREFILTER_MAX_CHARS = 6000;

/** Whitespace collapsed to single spaces and trimmed. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const BULLET = /^\s*(?:[-–—•·*▪◦●○■□➢➤✓✔→>]+|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+/u;

/** Lines, then sentences. Bullets and list numbers are removed; empty pieces are dropped. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = collapseWhitespace(rawLine.replace(BULLET, ""));
    if (!line) continue;
    // A sentence ends at . ! ? (or a closing quote/bracket after one) followed by space and a capital, digit or
    // opening quote. "e.g. Python", "U.S. citizens" and "5.5 years" stay together.
    const parts = line.split(/(?<=[.!?][)"'”’]?)\s+(?=["'“‘(]?[A-Z0-9])/u);
    let buffer = "";
    for (const part of parts) {
      buffer = buffer ? `${buffer} ${part}` : part;
      if (
        /\b(?:e\.g|i\.e|etc|vs|incl|approx|U\.S|U\.K|E\.U|Inc|Ltd|Co|Jr|Sr|Dr|Mr|Ms|Mrs|St|No)\.$/i.test(
          buffer,
        )
      )
        continue;
      out.push(buffer);
      buffer = "";
    }
    if (buffer) out.push(buffer);
  }
  return out;
}

const languageNames = LANGUAGE_ENGLISH_NAMES.filter((n) => n !== "English" && n.length > 3)
  .map((n) => n.replace(/\s+/g, "\\s+"))
  .join("|");

/** One pattern per requirement family of §7.5. */
export const REQUIREMENT_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  {
    id: "experience",
    pattern:
      /\b(years?|yrs?)\b[^.]{0,40}\b(experience|exp)\b|\b\d+\s*\+?\s*(years?|yrs?)\b|\bexperience\b[^.]{0,30}\b\d+\s*\+?\s*(years?|yrs?)\b/i,
  },
  { id: "degree", pattern: /\b(degree|bachelor'?s?|master'?s?|ph\.?\s?d|doctorate|diploma|MBA)\b/i },
  {
    id: "authorization",
    pattern:
      /\b(authori[sz]ed|authori[sz]ation|eligible\s+to\s+work|eligibility\s+to\s+work|right\s+to\s+work|work\s+permit|citizen(ship)?|permanent\s+resident|green\s+card|visas?|sponsor(ship|ed|ing|s)?)\b/i,
  },
  {
    id: "location",
    pattern:
      /\b(located|location|based\s+(in|out\s+of)|reside|residen(t|ts|cy|ce)|must\s+live|living\s+in|remote\s+(within|only|in|from)|(only|anywhere)\s+in|within\s+the\s+(us|u\.s\.|uk|eu|united)|countr(y|ies)|region)\b/i,
  },
  {
    id: "timezone",
    pattern:
      /\b(time\s*zones?|timezones?|hours|overlap|EST|EDT|PST|PDT|CST|CET|CEST|GMT|UTC|BST|IST|ET|PT|CT)\b/i,
  },
  {
    id: "onsite",
    pattern:
      /\b(on-?site|in[-\s]office|in[-\s]person|office|hybrid|relocat(e|ion|ing)|commut(e|ing|able))\b/i,
  },
  {
    id: "clearance",
    pattern: /\b(clearance|TS|SCI|secret|polygraph|export\s+control(s|led)?|ITAR|EAR|U\.?S\.?\s+persons?)\b/i,
  },
  {
    id: "language",
    pattern: new RegExp(
      `\\b(fluent|fluency|proficien(t|cy)|native|bilingual|English|${languageNames})\\b`,
      "i",
    ),
  },
  { id: "certification", pattern: /\b(certified|certification|certificate|licen[cs]ed?|licen[cs]ure)\b/i },
  {
    id: "salary",
    pattern:
      /\b(salary|compensation|pay\s+(range|band|scale)|base\s+pay|OTE)\b|[$€£¥₹]\s?\d|\d[\d,.]*\s?[kK]?\s?(USD|EUR|GBP|CAD|AUD|CHF)\b/,
  },
  // Added from the gold-set labeling (coordinator, 19 Dec 2026): the families above missed ~21 % of real
  // requirement sentences.
  { id: "office", pattern: /\boffice|\bin[-\s]person\b|\bremote\b|\bshift\b/i },
  { id: "location_line", pattern: /^\s*location\s*:/i },
  {
    id: "degree_abbreviation",
    // Case-sensitive on purpose, so ordinary words ("ms" in "200 ms", "bs") are not kept.
    pattern:
      /\bB\.?\s?Sc\b|\bBEng\b|\bM\.?\s?Sc\b|\bB\.?\s?A\.?(?![\w])|\bB\.?\s?S\.?(?![\w])|\bM\.?\s?S\.?(?![\w])/,
  },
  { id: "graduation", pattern: /\bgraduat/i },
  { id: "countries_list", pattern: /\bfollowing\s+(countries|locations)\b/i },
  // Added from the consensus labels (D39, 20 Dec 2026): home-office equipment that remote support roles require.
  {
    id: "equipment",
    pattern:
      /\b(\d+\s*mbps|internet\s+(connection|service|speed)|webcam|headset|\d+\s*gb\s+ram|processor)\b/i,
  },
  {
    id: "start_date",
    pattern:
      /\b(notice\s+period|start\s+date|available\s+to\s+start|start\s+(immediately|within|asap)|immediate\s+start|immediately\s+available)\b/i,
  },
];

/** LinkedIn tracking tags ("#LI-Hybrid", "#LI-Remote #LI-AB1") are recruiter metadata, not requirements. */
const LINKEDIN_TAGS_ONLY = /^\s*(?:#LI-[\w-]+[\s,;|]*)+$/i;

export function isRequirementCandidate(sentence: string): boolean {
  if (LINKEDIN_TAGS_ONLY.test(sentence)) return false;
  return REQUIREMENT_PATTERNS.some((p) => p.pattern.test(sentence));
}

export interface PrefilterResult {
  /** Kept sentences in description order. */
  sentences: string[];
  /** Sentences that matched before the caps. */
  matched: number;
}

export function prefilter(text: string | null | undefined): PrefilterResult {
  const all = splitSentences(text ?? "").filter(isRequirementCandidate);
  const sentences: string[] = [];
  let chars = 0;
  for (const s of all) {
    if (sentences.length >= PREFILTER_MAX_SENTENCES) break;
    if (chars + s.length > PREFILTER_MAX_CHARS) break;
    sentences.push(s);
    chars += s.length;
  }
  return { sentences, matched: all.length };
}

/** Quotes and dashes in one form, whitespace collapsed: the only normalisation the quote check allows. */
export function normalizeQuote(text: string): string {
  return collapseWhitespace(
    text
      .replace(/[‘’‛′]/g, "'")
      .replace(/[“”„″]/g, '"')
      .replace(/[‐‑‒–—]/g, "-"),
  );
}

/**
 * The quote check of §7.5: the model's quote, whitespace-collapsed, must appear verbatim in the kept text. Returns
 * the kept sentence that contains it (or the first one it starts in when it spans sentences), or null.
 */
export function findQuote(quote: string, sentences: string[]): string | null {
  const q = normalizeQuote(quote);
  if (!q) return null;
  const normalized = sentences.map(normalizeQuote);
  const idx = normalized.findIndex((s) => s.includes(q));
  if (idx >= 0) return sentences[idx] ?? null;
  const joined = normalized.join(" ");
  const at = joined.indexOf(q);
  if (at < 0) return null;
  let offset = 0;
  for (let i = 0; i < normalized.length; i++) {
    const len = (normalized[i] as string).length;
    if (at < offset + len) return sentences[i] ?? null;
    offset += len + 1;
  }
  return null;
}
