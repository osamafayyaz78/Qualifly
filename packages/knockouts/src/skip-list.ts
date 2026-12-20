/**
 * Non-screening questions recognised by code (Spec 02 §7.3, Q6a, Q22): identity, contact, links, marketing,
 * follow-ups and documents. Applied only to free-text and file fields, never to selects, and stored as
 * `classified` / `skip_rule` with no conditions and no LLM call.
 *
 * Safety: a label that also contains a screening word (authorization, sponsorship, residence, salary, years, …)
 * is never skipped, so "If located in the US, in what city and state do you reside?" still reaches the classifier.
 */
import type { QuestionFieldType } from "@qualifly/core";

export type SkipCategory = "names" | "contact" | "links" | "marketing" | "follow_ups" | "documents";

export interface SkipPattern {
  id: string;
  category: SkipCategory;
  pattern: RegExp;
}

export const SKIP_FIELD_TYPES: ReadonlySet<QuestionFieldType> = new Set(["text", "textarea", "file"]);

export const SKIP_PATTERNS: readonly SkipPattern[] = [
  // names
  { id: "first_name", category: "names", pattern: /\bfirst\s+name\b/i },
  { id: "last_name", category: "names", pattern: /\b(last|family|sur)\s*name\b/i },
  { id: "legal_name", category: "names", pattern: /\blegal\s+(first\s+|last\s+|full\s+)?name\b/i },
  { id: "preferred_name", category: "names", pattern: /\bpreferred\s+(first\s+|last\s+|full\s+)?name\b/i },
  { id: "full_name", category: "names", pattern: /\bfull\s+name\b/i },
  { id: "name_alone", category: "names", pattern: /^\s*(your\s+)?name\s*[:*?]?\s*$/i },
  { id: "name_prefer", category: "names", pattern: /\bname\s+you('|’)?d\s+prefer\b/i },
  { id: "name_pronunciation", category: "names", pattern: /\bname\s+pronunciation\b/i },
  { id: "pronouns", category: "names", pattern: /\bpronouns?\b/i },
  // contact
  { id: "email", category: "contact", pattern: /\be-?mail(\s+address)?\b/i },
  { id: "phone", category: "contact", pattern: /\b(phone|mobile|cell)(\s+number)?\b/i },
  { id: "address_line", category: "contact", pattern: /\baddress\s+line\b/i },
  { id: "city_alone", category: "contact", pattern: /^\s*(current\s+)?city\s*[:*?]?\s*$/i },
  { id: "postal_code", category: "contact", pattern: /\b(zip|postal|post)\s*(\/\s*(zip|postal)\s*)?code\b/i },
  // links
  { id: "linkedin", category: "links", pattern: /\blinked\s*in\b/i },
  { id: "github", category: "links", pattern: /\bgit\s*hub\b/i },
  { id: "website", category: "links", pattern: /\b(personal\s+)?web\s*site\b/i },
  { id: "portfolio", category: "links", pattern: /\bportfolio\b/i },
  {
    id: "twitter",
    category: "links",
    pattern: /\btwitter\b|^\s*x(\.com)?\s*(handle|profile|url)?\s*[:*?]?\s*$/i,
  },
  { id: "personal_site", category: "links", pattern: /\bpersonal\s+(site|page|url)\b/i },
  { id: "blog", category: "links", pattern: /\bblog\b/i },
  { id: "stackexchange", category: "links", pattern: /\bstack\s*(exchange|overflow)\b/i },
  // marketing
  {
    id: "how_did_you_hear",
    category: "marketing",
    pattern: /\bhow\s+did\s+you\s+(hear|learn|find\s+out)\b/i,
  },
  { id: "referred_by", category: "marketing", pattern: /\breferred\s+by\b/i },
  { id: "referral", category: "marketing", pattern: /\breferral\b/i },
  { id: "who_referred", category: "marketing", pattern: /\bwho\s+referred\s+you\b/i },
  // follow-ups
  { id: "if_other", category: "follow_ups", pattern: /^\s*if\b[^?]*\bother\b.*\bplease\b/i },
  {
    id: "if_yes_explain",
    category: "follow_ups",
    pattern:
      /^\s*if\s+(yes|so|no|you\s+(answered|selected|chose|heard))\b.*\b(please|explain|describe|specify|share|provide|identify|state)\b/i,
  },
  {
    id: "please_specify",
    category: "follow_ups",
    pattern: /^\s*please\s+(specify|explain|describe|elaborate)\s*[:.]?\s*$/i,
  },
  { id: "anything_else", category: "follow_ups", pattern: /\banything\s+else\b/i },
  {
    id: "additional_information",
    category: "follow_ups",
    pattern: /\badditional\s+(information|info|comments)\b/i,
  },
  // documents
  { id: "resume", category: "documents", pattern: /\br[ée]sum[ée](?!\p{L})/iu },
  { id: "cv", category: "documents", pattern: /\bCV\b/ },
  { id: "cover_letter", category: "documents", pattern: /\bcover\s+letter\b/i },
  { id: "transcript", category: "documents", pattern: /\btranscripts?\b/i },
  { id: "work_sample", category: "documents", pattern: /\bwork\s+samples?\b/i },
];

/** Words that mean a label may carry a knockout; such a label is never skipped. */
export const SCREENING_VETO =
  /\b(authori[sz]|sponsor|visa|citizen|nationalit|resid|located|location|relocat|live\s+in|based\s+in|eligib|right\s+to\s+work|work\s+permit|clearance|salary|compensation|pay\b|years?\b|degree|notice|start\s+date|time\s*zone|countr|(city|which|what|u\.?s\.?)\s*(,|and|or)?\s*state\b|state\s+of\s+residence|on-?site|in[-\s]office|hybrid|commut|fluen|certif|licen[cs]e)/i;

/** The id of the first matching skip pattern, or null. */
export function matchSkipList(q: { text: string; fieldType: QuestionFieldType | null }): string | null {
  if (!q.fieldType || !SKIP_FIELD_TYPES.has(q.fieldType)) return null;
  if (SCREENING_VETO.test(q.text)) return null;
  for (const p of SKIP_PATTERNS) if (p.pattern.test(q.text)) return p.id;
  return null;
}
