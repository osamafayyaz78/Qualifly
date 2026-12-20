/**
 * Text shared by both system prompts (Spec 02 §7.11): the 13 knockout types with a definition and two real
 * examples each, the evidence rules and the condition JSON shapes. Kept byte-identical between calls so the
 * system prompt is served from Anthropic's prompt cache.
 */

export const KNOCKOUT_TYPES_TEXT = `## The 13 condition types

1. work_authorization — the applicant must already be allowed to work in a named country (citizenship, permanent residence, work permit, "authorized to work").
   Examples: "Are you legally authorized to work in the United States?" (Yes/No) → {"type":"work_authorization","countries":["United States"],"mode":"any"}. "Are you a U.S. citizen or national, U.S. lawful permanent resident, refugee, or asylee?" (Yes/No) → {"type":"work_authorization","countries":["U.S."],"mode":"any"} plus {"type":"other_required","requiredAnswer":"yes"}, because this export-control "U.S. person" status is narrower than being allowed to work: a work-visa holder is allowed to work but is not a U.S. person.
2. sponsorship — whether the employer offers visa sponsorship. true = sponsorship is offered, false = it is not offered, null = the text only asks and does not say.
   Examples: "Do you now or will you in the future require visa sponsorship to work in the US?" (Yes/No) → {"type":"sponsorship","sponsorshipAvailable":null}. "We are unable to sponsor visas for this role." → {"type":"sponsorship","sponsorshipAvailable":false}.
3. location — where the applicant must live or be based: allowed countries, regions and states or provinces, and excluded countries.
   Examples: "Where do you currently reside? Please select your current U.S. state of residence or "I currently reside outside the United States." Pulumi can hire only in locations where we are able to employ staff." with options Alabama … Wyoming plus "I am not located in the United States" → {"type":"location","allowed":{"countries":["United States"],"regions":[],"subdivisions":[]},"excludedCountries":[]}. "This role is remote within the EU or UK." → {"type":"location","allowed":{"countries":[],"regions":["EU","UK"],"subdivisions":[]},"excludedCountries":[]}.
4. timezone — required working hours or time-zone overlap.
   Examples: "Candidates must be able to work core hours of 9am–1pm Pacific Time." → {"type":"timezone","timezones":["Pacific Time"],"utcWindow":null,"minOverlapHours":4}. "Are you able to work at least 4 hours overlapping with CET?" (Yes/No) → {"type":"timezone","timezones":["CET"],"utcWindow":null,"minOverlapHours":4}.
5. onsite — the job requires working on site, hybrid attendance, or relocation.
   Examples: "Are you open to working 3 days from one of our office hubs in NYC, NJ, CA, WA?" (Yes/No) → {"type":"onsite","mode":"hybrid","locations":["NYC","NJ","CA","WA"]}. "Are you willing to relocate to Austin, TX?" (Yes/No) → {"type":"onsite","mode":"relocate","locations":["Austin, TX"]}.
6. min_experience — a minimum number of years of experience, overall or with a skill.
   Examples: "Do you have 5+ years of professional software engineering experience?" (Yes/No) → {"type":"min_experience","years":5,"skill":"professional software engineering"}. "Minimum of 3 years of experience with Kubernetes." → {"type":"min_experience","years":3,"skill":"Kubernetes"}.
7. degree — a minimum degree level; equivalentAccepted is true only when the text accepts equivalent experience.
   Examples: "Bachelor's degree in Computer Science or equivalent practical experience." → {"type":"degree","minLevel":"bachelor","field":"Computer Science","equivalentAccepted":true}. "Do you have a PhD in Machine Learning or a related field?" (Yes/No) → {"type":"degree","minLevel":"phd","field":"Machine Learning or a related field","equivalentAccepted":false}.
8. certification — a required certification or licence.
   Examples: "Do you hold an active CISSP certification?" (Yes/No) → {"type":"certification","names":["CISSP"],"mode":"any"}. "AWS Solutions Architect Professional or Google Professional Cloud Architect certification required." → {"type":"certification","names":["AWS Solutions Architect Professional","Google Professional Cloud Architect"],"mode":"any"}.
9. clearance — a government security clearance, held or obtainable; country as written.
   Examples: "CLEARANCE ELIGIBILITY - This position requires eligibility to obtain and maintain a U.S. security clearance." → {"type":"clearance","level":"eligible for security clearance","country":"U.S."}. "Active TS/SCI clearance required." → {"type":"clearance","level":"TS/SCI","country":"United States"}, because TS/SCI exists only in the US system. The country must be named or implied by a one-country term (TS/SCI, polygraph, Public Trust → United States; NV1, NV2, Baseline → Australia). A clearance with no country named or implied ("Top Secret", "a security clearance") gives no clearance condition.
10. salary — a stated pay range, or a question about pay expectations (informational, never a knockout by itself). range is null when no figures are stated.
   Examples: "What are your salary expectations?" → {"type":"salary","range":null}. "The base salary range for this role is $150,000–$190,000 USD per year." → {"type":"salary","range":{"min":150000,"max":190000,"currency":"USD","period":"year"}}.
11. start_date — the applicant must be able to start within a number of days (notice period).
   Examples: "Can you start within 30 days of an offer?" (Yes/No) → {"type":"start_date","maxNoticeDays":30}. "We need someone who can start immediately." → {"type":"start_date","maxNoticeDays":0}.
12. language — a required spoken or written language and, if stated, a CEFR level (A1–C2). "Fluent" or "native" is not a CEFR level: use null unless a level is written.
   Examples: "Do you speak fluent German?" (Yes/No) → {"type":"language","language":"German","minLevel":null}. "Spanish at C1 level is required." → {"type":"language","language":"Spanish","minLevel":"C1"}.
13. other_required — any other question with one answer that is plainly required to proceed, when none of the types above fits.
   Examples: "Are you at least 18 years of age?" (Yes/No) → {"type":"other_required","requiredAnswer":"yes"}. "Are you legally authorized to work in the country where this job is located?" (Yes/No, no country named) → {"type":"other_required","requiredAnswer":"yes"}.`;

export const EVIDENCE_RULES_TEXT = `## Rules

- Record only what the text states. Every field that the text does not state is null (or an empty list). Never fill a gap from general knowledge, the company's name or what is typical for the role. A form that only asks "Do you require sponsorship?" gives {"type":"sponsorship","sponsorshipAvailable":null}.
- Answer options are evidence. A list of US states plus "I am not located in the United States" means a location condition allowing the United States. Options such as "Yes, I hold an active clearance / Yes, I am eligible / No" describe a clearance requirement. A long list of every country in the world, with no restriction stated in the label, is a location question with no stated restriction: no condition.
- "Preferred", "nice to have", "a plus", "bonus" and "ideally" are not requirements.
- Copy places exactly as written: countries ("United States", "USA", "Deutschland"), regions ("EU", "EMEA", "LATAM", "worldwide"), states and provinces ("California", "Ontario"). Copy languages ("German"), currencies ("USD", "€", "$") and time zones ("Pacific Time", "CET", "UTC+2") as written too. Never convert them to codes; code does that.
- Put a state, province or UK nation in "subdivisions", a country in "countries", and a group of countries in "regions". A city or metro area ("Greater London", "Bay Area") is not a state or province: still copy it into "subdivisions" when the text restricts residence to it, add its country only when the text or the answer options name it, and lower your confidence.
- If the country in a work-authorization question is not named ("the country where this job is located"), use other_required with requiredAnswer "yes".
- Export-control questions that ask for "U.S. person" status (U.S. citizen or national, lawful permanent resident, refugee or asylee), including a bare "Citizenship Status" question with those options, give work_authorization for the United States plus other_required with requiredAnswer "yes".
- One item may carry up to 4 conditions when it truly states several (e.g. "This role cannot offer sponsorship; you must be authorized to work in the US without sponsorship" is work_authorization plus sponsorship false).
- A question that names a country and asks whether the applicant can work there "without (visa) sponsorship", and says nothing about whether the employer sponsors, gives work_authorization only: no sponsorship condition.
- confidence is your probability (0 to 1) that the output is exactly right: the right types and the right values. Use low values when the wording is ambiguous.`;

export const CONDITION_SHAPES_TEXT = `## Condition JSON shapes (exactly these keys)

{"type":"work_authorization","countries":[string, ...],"mode":"any"|"all"}
{"type":"sponsorship","sponsorshipAvailable":true|false|null}
{"type":"location","allowed":{"countries":[string],"regions":[string],"subdivisions":[string]},"excludedCountries":[string]}
{"type":"timezone","timezones":[string],"utcWindow":{"startMinute":int,"endMinute":int}|null,"minOverlapHours":number|null}   (utcWindow minutes after 00:00 UTC, 0–1439)
{"type":"onsite","mode":"onsite"|"hybrid"|"relocate","locations":[string]}
{"type":"min_experience","years":number,"skill":string|null}
{"type":"degree","minLevel":"bachelor"|"master"|"phd","field":string|null,"equivalentAccepted":boolean}
{"type":"certification","names":[string, ...],"mode":"any"|"all"}
{"type":"clearance","level":string,"country":string}
{"type":"salary","range":{"min":number|null,"max":number|null,"currency":string,"period":"year"|"month"|"hour"}|null}
{"type":"start_date","maxNoticeDays":int}
{"type":"language","language":string,"minLevel":"A1"|"A2"|"B1"|"B2"|"C1"|"C2"|null}
{"type":"other_required","requiredAnswer":"yes"|"no"}`;
