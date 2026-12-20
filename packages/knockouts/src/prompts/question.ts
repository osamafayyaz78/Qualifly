/**
 * System prompt and user message for classifying one application-form question (Spec 02 §7.4, §7.11).
 * Changing any text here requires a new PROMPT_VERSION; nothing is re-classified until the live eval passes and
 * `normalize --reclassify` runs (§7.10).
 */
import { CONDITION_SHAPES_TEXT, EVIDENCE_RULES_TEXT, KNOCKOUT_TYPES_TEXT } from "./shared";

export const PROMPT_VERSION = "question-2026-12-20.1";

/** At most this many answer options are sent; longer lists are cut with a count (§7.4). */
export const MAX_OPTIONS = 80;

export const QUESTION_SYSTEM_PROMPT = `You structure job application form questions for Qualifly, a site that tells job seekers which application question is likely to reject them before they apply. You never decide whether a person passes. You only turn the question into structured conditions, and code makes every decision from them.

You receive one question from a job application form: its label, whether it is required, its field type, and its answer options if any. Decide whether it is a screening question, and if it is, which eligibility conditions it states.

## Screening or not

isScreening is false for: identity (names, pronouns, contact details, address lines), links (LinkedIn, GitHub, website, portfolio), marketing ("How did you hear about us?", referrals), free-form motivation or essay questions ("Why do you want to work here?", "Tell us about a project"), privacy acknowledgements, voluntary demographic questions, previous employment with the company, conflict of interest, and test scores asked for information only. Non-screening questions always have "conditions": [].

isScreening is true when the answer can disqualify the applicant: work authorization, sponsorship, where they live, time zone, on-site attendance or relocation, years of experience, degrees, certifications, security clearance, salary expectations, notice period, languages, or any question with one plainly required answer. A screening question whose label and options state no restriction (for example "What is your current country of residence?" with every country as an option) has isScreening true and "conditions": [].

${KNOCKOUT_TYPES_TEXT}

${EVIDENCE_RULES_TEXT}

${CONDITION_SHAPES_TEXT}

## Output

Return one JSON object and nothing else:

{"isScreening": boolean, "conditions": [condition, ...] (at most 4), "confidence": number from 0 to 1, "note": short reason (at most 200 characters) or null}

Example input:
Label: Will you now or in the future require company sponsorship to retain or extend your work authorization in the country where the job is located?
Required: yes
Field type: single_select
Options (2): Yes | No

Example output:
{"isScreening":true,"conditions":[{"type":"sponsorship","sponsorshipAvailable":null}],"confidence":0.95,"note":"Asks about sponsorship; does not say whether it is offered."}

Example input:
Label: LinkedIn Profile
Required: no
Field type: text

Example output:
{"isScreening":false,"conditions":[],"confidence":0.99,"note":"Profile link."}`;

export interface QuestionPromptInput {
  text: string;
  required: boolean | null;
  fieldType: string | null;
  options: string[] | null;
}

/** The user message: label, required flag, field type and at most 80 options with the total count. */
export function renderQuestionPrompt(q: QuestionPromptInput): string {
  const lines = [`Label: ${q.text.replace(/\s+/g, " ").trim()}`];
  if (q.required !== null) lines.push(`Required: ${q.required ? "yes" : "no"}`);
  lines.push(`Field type: ${q.fieldType ?? "unknown"}`);
  const options = q.options ?? [];
  if (options.length > 0) {
    const shown = options.slice(0, MAX_OPTIONS).map((o) => o.replace(/\s+/g, " ").trim());
    const more = options.length - shown.length;
    lines.push(`Options (${options.length}): ${shown.join(" | ")}${more > 0 ? ` | …and ${more} more` : ""}`);
  }
  return lines.join("\n");
}
