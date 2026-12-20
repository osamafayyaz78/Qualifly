/**
 * System prompt and user message for classifying one application-form question (Spec 02 §7.4, §7.11).
 * Changing any text here requires a new PROMPT_VERSION; nothing is re-classified until the live eval passes and
 * `normalize --reclassify` runs (§7.10).
 */
import { CONDITION_SHAPES_TEXT, EVIDENCE_RULES_TEXT, KNOCKOUT_TYPES_TEXT } from "./shared";

export const PROMPT_VERSION = "question-2026-12-20.4";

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

## Decisions for common questions

- Citizenship of a named country or bloc ("Are you an EU citizen?") is work_authorization for that country or region.
- Authorization to work in the applicant's own country of residence ("Are you eligible to work in your country of residence?") states no restriction for this job: isScreening true, no condition.
- A work-authorization question whose answer options include needing sponsorship ("I will require sponsorship", "My authorization requires sponsorship or renewal") also gets {"type":"sponsorship","sponsorshipAvailable":null}. So does a free-text follow-up that asks what sponsorship the applicant needs.
- A question with no country named ("the country where this job is located", "where you are applying", "the location(s) you selected") that also asks about sponsorship ("without requiring sponsorship, now or in the future") gets other_required "yes" plus sponsorship null.
- Citizenship of sanctioned countries ("Are you a citizen of Cuba, Iran, North Korea or Syria?") is other_required with requiredAnswer "no". Being located in them ("Are you located in Belarus, Cuba, Iran…?") is a location condition: allowed regions ["worldwide"], excludedCountries those countries.
- A list of every US state (with or without "Not in the US"), even when the label says the answer is only for information, is a location condition allowing the United States with no subdivisions. A list of every part of one country (England, Scotland, Wales, Northern Ireland) is that country with no subdivisions. A list of only some states allows just those states. A list of US states and Canadian provinces allows both countries.
- A country list that ends in "Other", with no restriction in the label, gives no condition. When the label says these are the only countries accepted, it is a location condition with the listed countries.
- On-site days: 5 days or Monday to Friday is onsite; any smaller minimum, including ranges such as "3–5 days" or "4–5 days" and "3+ days", is hybrid. Living within commuting distance of an office, or being ready to relocate there, with no days stated, is onsite with mode "onsite".
- Clearance: a yes/no question about holding or being eligible for a clearance of a named or implied country ("Do you hold an active US clearance?", "TS clearance with SCI eligibility?", "SC or DV clearance in the UK?") is a clearance condition. A select or free-text question asking which clearance the applicant holds (options such as "Top Secret / Secret / None"), and a role that only "may require" a clearance, give no condition.
- A question about the applicant's level in a language ("What is your level of English?") is a language condition with minLevel null.
- Required working hours or overlap ("comfortable working during US hours", "early starts at 8am ET") is a timezone condition. A question whose options are a closed list of some time zones is a timezone condition with those zones. "What time zone are you in?" asked as free text or with every zone as an option gives no condition. A time zone inside a named country ("Are you in the ET time zone in the United States?") is a location condition for that country plus a timezone condition.
- Shift work, on-call rotations, weekend work and flexible hours ("a monthly 24/7 on-call rotation", "rotational shifts and weekends") are other_required "yes", not timezone.
- A question that only asks whether the applicant is in a city or metro area ("Are you located in the Bay Area?", "Do you live in or around London?", "Hamburg or Berlin?"), with no stated requirement and no state or country named, gives no location condition. When a state or country is named, use it ("based in Austin, Texas" → the state of Texas; "located in Germany" → Germany).
- "Are you willing to complete [a step of the hiring process]?" (identity verification, background check, assessment) and "Are you willing to use your own computer or equipment?" are other_required "yes".
- Being enrolled in a degree program, or having a degree only by a future date ("By June 2030, will you have your Master's?", "currently enrolled in, or completed in the last 12 months, a PhD"), is other_required "yes", not degree.
- Acknowledgements and agreements ("I agree…", "I understand…", "Please read the arbitration agreement", AI-use or plagiarism policies) give no condition.
- A yes/no question about a skill or tool with no stated requirement is screening with no condition. A question about which programming language the applicant prefers is not screening.
- "A degree" with no level means a bachelor's degree. When degrees are offered as alternatives with different years ("Master's + 10 years or PhD + 6 years"), use the weakest combination.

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
