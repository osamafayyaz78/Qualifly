# Labeling guide (Spec 02 §8.1, Q9)

Claude drafts every label from production data following this guide; Osama reviews and corrects every row and sets `"reviewed": true`. Only a fully reviewed set makes the gate binding.

**The one rule:** label what the text *states*, in the core condition format, and nothing more. When the text does not state a field, it is `null` (or an empty list). "Unknown" beats a guess: a label that guesses teaches us to accept wrong verdicts.

## 1. Files and rows

One JSON object per line. Lines starting with `//` are comments.

```jsonc
// gold-questions.jsonl
{"id":"q001","text":"Do you now or will you in the future require visa sponsorship to work in the US?","fieldType":"single_select","options":["Yes","No"],"required":true,"isScreening":true,"conditions":[{"type":"sponsorship","sponsorshipAvailable":null}],"reviewed":false,"note":"","textHash":"<questions.text_hash>"}
// gold-descriptions.jsonl
{"id":"d001","ats":"lever","company":"Acme","title":"Backend Engineer","descriptionText":"…full text…","requirements":[{"sentence":"You must be authorized to work in the United States.","conditions":[{"type":"work_authorization","countries":["US"],"mode":"any"}]}],"reviewed":false}
// gold-titles.jsonl
{"title":"Senior Site Reliability Engineer","isIt":true,"track":"devops_sre","reviewed":false}
// language.jsonl
{"id":"l001","text":"…first paragraphs of a description…","language":"other","reviewed":false,"note":"German"}
```

- Copy `text`, `options` and `descriptionText` **exactly** from production (`questions.text`, `questions.options[].label`, `postings.description_text`). Do not fix typos or whitespace: the eval sends the same input the classifier sees.
- `fieldType` is Spec 01's: `text`, `textarea`, `single_select`, `multi_select`, `boolean`, `file`, `other`.
- `required` is the form's required flag where it was seen (null if unknown).
- Use `note` for anything a reviewer should know ("ambiguous: country not named").

## 2. Condition format (core, without `source`, `sourceText`, `confidence`)

Codes, not names: countries ISO 3166-1 alpha-2 (`US`, `GB`, `DE`); regions one of `EU EEA UK NA LATAM APAC EMEA MENA WORLDWIDE`; subdivisions ISO 3166-2 (`US-CA`, `CA-ON`, `GB-SCT`); languages ISO 639-1 (`de`); currencies ISO 4217 (`USD`); time zones IANA (`America/New_York`).

| Type | Fields |
|---|---|
| `work_authorization` | `countries` (≥ 1), `mode` (`any` unless the text needs all) |
| `sponsorship` | `sponsorshipAvailable`: `true` offered · `false` not offered · `null` only asked |
| `location` | `allowedCountries`, `allowedRegions`, `allowedSubdivisions`, `excludedCountries` (all four keys, lists may be empty; at least one allowed place) |
| `timezone` | `timezones`, `utcWindow` `{startMinute,endMinute}` (minutes after 00:00 UTC) or null, `minOverlapHours` or null |
| `onsite` | `mode` (`onsite`, `hybrid`, `relocate`), `locations` (as written) |
| `min_experience` | `years` (0–40), `skill` or null for overall experience |
| `degree` | `minLevel` (`bachelor`, `master`, `phd`), `field` or null, `equivalentAccepted` |
| `certification` | `names` (≥ 1), `mode` |
| `clearance` | `level` (as written), `country` |
| `salary` | `range` `{min,max,currency,period}` or null when no figures |
| `start_date` | `maxNoticeDays` (0–365) |
| `language` | `language`, `minLevel` (CEFR) or null |
| `other_required` | `requiredAnswer` (`yes`/`no`) |

The eval compares **types** (gate) and these **key fields** (gate): countries/regions/subdivisions as sets, work-authorization mode, `sponsorshipAvailable`, years, degree level, language and level, clearance country, onsite mode, `requiredAnswer`. Other fields are kept for review but not scored; still label them carefully.

## 3. Form questions

### Screening or not

`isScreening: false` and `conditions: []` for identity (names, pronouns, contact details, address lines), links, marketing ("How did you hear…", referrals), free-form motivation or essays, privacy acknowledgements, voluntary demographics, previous employment with the company, conflict of interest, and test scores asked for information.

`isScreening: true` when the answer can disqualify: authorization, sponsorship, residence, time zone, on-site/relocation, experience, degree, certification, clearance, salary expectations, notice period, language, or one plainly required answer. A screening question that states no restriction keeps `conditions: []` (e.g. "What is your current country of residence?" with every country as an option).

### Decisions for common questions

| Question | Label |
|---|---|
| "Do you (now or in the future) require sponsorship…?" (Yes/No) | `sponsorship`, `sponsorshipAvailable: null` |
| "Are you legally authorized to work in the United States?" | `work_authorization` `["US"]`, `any` |
| "Are you authorized to work in the country where this job is located?" (no country named) | `other_required`, `requiredAnswer: "yes"` (P1). If the same question also asks about sponsorship, add `sponsorship`, `sponsorshipAvailable: null` |
| Pulumi: "Where do you currently reside? Please select your current U.S. state of residence or 'I currently reside outside the United States.'…" with 50 states + "I am not located in the United States" | `location` `allowedCountries: ["US"]`, no subdivisions (every state is allowed) |
| A state list that offers only some states ("We can hire in CA, NY, TX") | `location` `allowedCountries: ["US"]`, `allowedSubdivisions: ["US-CA","US-NY","US-TX"]` |
| "Based in Greater London or within commuting distance" | `location` `allowedCountries: ["GB"]` (Greater London is not an ISO subdivision); note it |
| "Remote within the EU or UK" | `location` `allowedRegions: ["EU","UK"]` |
| "Europe" (unspecified) | do not translate into EU/EEA; label the countries only if listed, otherwise `location` with the reviewer's decision and a note "Europe" |
| Export-control "U.S. person" questions ("U.S. citizen, permanent resident, refugee or asylee?", or "Citizenship Status" with those options) | `work_authorization` `["US"]`, `any` **plus** `other_required`, `yes` (P7): a work-visa holder may work in the US but is not a U.S. person |
| "This position requires eligibility to obtain a U.S. security clearance" | `clearance`, `level: "eligible"`, `country: "US"` |
| "Are you at least 18?" | `other_required`, `yes` |
| "Can you perform the essential functions with or without accommodation?" | `other_required`, `yes` |
| "Are you open to relocation?" (no place) | `onsite`, `mode: "relocate"`, `locations: []` |
| "Are you open to working 3 days a week from our NYC office?" | `onsite`, `hybrid`, `["NYC"]` |
| "What are your salary expectations?" | `salary`, `range: null` |
| "What is your notice period?" (options) | `isScreening: true`, `conditions: []` unless a maximum is stated |
| "Do you have 5+ years of …?" | `min_experience`, `years: 5`, skill as written |
| GPA / SAT / GRE scores (informational) | `isScreening: false` |
| "Are you located in Cuba, Iran, North Korea, Syria or Russia?" | `location` with `allowedRegions: ["WORLDWIDE"]` and those countries in `excludedCountries` |

Several conditions in one question are fine (at most 4), e.g. "We cannot sponsor; you must be authorized to work in the US without sponsorship" → `work_authorization` + `sponsorship false`. A question that names a country and only asks "Do you have the right to work in Canada without visa sponsorship?", with no statement of the employer's policy, is `work_authorization` alone (Osama, Disputed tab: q231, q233, q327).

## 4. Descriptions

- Pick English descriptions from production, **at least 8 per ATS** (Greenhouse, Lever, Ashby, Workable), 40+ in total, mixing remote and on-site roles.
- List **every** hard-requirement sentence, copied exactly (one entry per sentence; a sentence with two conditions has both in `conditions`). Skills without years, duties, benefits and EEO text are not requirements.
- "Preferred", "a plus", "bonus", "ideally", "nice to have" are not requirements. "5+ years required, 7 preferred" → `min_experience 5`.
- A stated salary range is a `salary` requirement. "We sponsor visas" → `sponsorship true`; "We cannot sponsor" → `false`.
- A description with no requirement has `"requirements": []`; keep a few such rows.
- These sentences also measure the **pre-filter**: a sentence the code drops can never be extracted. Copy the sentence as it appears on its line (the pre-filter splits lines and sentences and strips bullets).

## 5. Titles

300 random stored titles (`postings.title`), including some the IT filter rejected if available. `isIt` is the reviewer's judgment of whether the role is an IT role of the kind Qualifly targets; `track` is one of the `ItTrack` values when IT, `null` otherwise. Measured only; the filter fix is a later Spec 01 amendment.

## 6. Language

About 30 descriptions: ~20 English (including short ones and ones full of code words) and ~10 in other languages (German, French, Spanish, Portuguese, Dutch, Polish…). Label the language of the description as a whole; a German description with an English job title is `other`.

## 7. Sampling and coverage (questions)

- ≥ 300 real form questions, weighted toward questions asked by many postings, with **≥ 15 per knockout type** where production has them and **≥ 60 non-screening**.
- Include near-duplicates that differ in meaning (sponsorship asked vs stated), long option lists (countries, states, metro areas), and free-text questions that look like identity fields but screen ("If located in the US, in what city and state do you reside?").
- Never include a question whose label carries personal data.

## 8. Review checklist (Osama)

1. Is the item screening, and are the condition types right?
2. Are codes correct and complete (every allowed country, every listed state)?
3. Is anything filled in that the text does not state? Remove it.
4. Set `"reviewed": true`, add a `note` for any judgment call.

## 9. Policies (confirmed by Osama, 20 Dec 2026)

| # | Policy |
|---|---|
| P1 | Work authorization "in the country of this job" with no country named: a requirement, `other_required: "yes"` (plus `sponsorship: null` when sponsorship is also asked). Osama changed this from the draft's "informational" |
| P2 | Country lists that include "Other": informational, unless the label says the list is complete ("the only countries where we accept applications"): then `location` with the listed countries |
| P3 | A US-state list plus "Not in the US": location allowing the US (or only the listed states when some are missing) |
| P4 | 5 days or Mon–Fri in the office = onsite; any smaller minimum = hybrid |
| P5 | Clearance country only when stated or implied by a one-country term (TS/SCI, polygraph → US; NV2 → AU); plain "Top Secret" with no country: informational |
| P6 | Sanctioned-citizenship questions: `other_required: "no"`; "located in" those countries: location worldwide minus them |
| P7 | Export-control "U.S. person" questions (including "Citizenship Status"): work authorization US **plus** `other_required: "yes"`. Osama changed this from the draft's "work authorization US" after 4 of the 5 review agents flagged it |
| P8 | "A degree" = bachelor; disjunctions = the weakest combination; enrolled/graduating = `other_required` |
| P9 | Skill yes/no questions with no stated requirement: screening, informational; programming-language preferences: not screening |

## 10. Who reviewed each row (D39)

Osama reviewed every title and language row, 13 questions and 6 descriptions himself (`reviewedBy: "human"`). The other question and description rows were labeled again from scratch by 5 independent agents that saw only this guide, the policies above and the item, never the draft or each other. A row counts as reviewed (`reviewedBy: "consensus"`) only when all 5 agree on everything the eval scores: `isScreening`, the condition types and their key fields for a question, the condition types for a description. Rows where they disagreed, and rows where all 5 disagreed with the first draft, went to Osama on the review sheet's "Disputed" tab; a split row he has not decided stays `reviewed: false`.

The agents are the same family of model as the classifier, so they can share its blind spots. The eval therefore also reports accuracy on the human-reviewed rows alone.
