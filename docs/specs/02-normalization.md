# Spec 02: Normalization & evals

**Status:** Approved (19 Dec 2026). Wave 1. Owner of `packages/knockouts` and `packages/evals`.

Grilled with Osama on 19 Dec 2026: Round 1 (Q1–Q15) and Round 2 (Q16–Q23) accepted, with one change: **only English postings are processed** (Q21). Osama also considered a rules-only or free-model design (Q24) and kept the original plan: Haiku 5.5 first, Sonnet 5.5 for low confidence, $10 of prepaid credit. A few technical details that follow from those answers were not asked separately; they are marked **(R3 default)** and can be changed in review.

## 1. Purpose and scope

Spec 01 stores raw application questions and descriptions. Spec 02 turns them into the structured **conditions** of Spec 00 (`@qualifly/core` `Condition`): work authorization, sponsorship, location, timezone, onsite, years of experience, degree, certification, clearance, salary, start date, language and other required answers. It also proves the result is accurate before anything is shown to users.

- Classify every Greenhouse form question once (questions are de-duplicated by text, so one classification serves every posting that asks it).
- Extract hard requirements from the description of every English posting, on all four ATS, and store each one as a question row with its exact sentence.
- Keep the LLM to structuring text; code decides everything else: the skip list, place-name mapping, quote checks, confidence routing, precedence, budgets.
- Build the labeled sets and the accuracy gate (`packages/evals`), and a title-precision set for the IT filter.
- Run daily after the crawl, within the monthly LLM cap.

## 2. Out of scope

- Verdicts against a user's Answer Profile (Spec 03). Spec 02 never says whether a person passes.
- Pages and API routes that show conditions (Spec 05).
- Repost detection (Spec 04).
- Tuning the IT title filter. Spec 02 only measures it (Q14); the fix is a later Spec 01 amendment.
- Non-English postings: detected and skipped (Q21).
- Lever, Ashby and Workable application forms (not public; their descriptions are covered).

## 3. Depends on

- **Spec 00**: `Condition` and enums in `@qualifly/core`; `questions`, `posting_questions`, `postings`, `llm_usage`, `settings`, `job_runs` in `@qualifly/db`; `LlmClient` (budget-guarded), `Settings`, `Logger` in `@qualifly/platform`; the jobs runner.
- **Spec 01**: questions with `source = 'form'`, `field_type`, `options`, `status = 'pending'`; postings with `description_text` and `normalization_status = 'pending'`; the daily `crawl.yml` workflow.
- **Anthropic API**: Haiku 5.5 and Sonnet 5.5. Osama buys $10 of prepaid credit and adds the `ANTHROPIC_API_KEY` GitHub secret before production verification (Q15). Until then everything runs on recorded responses.

Prices used (platform.claude.com pricing, checked 19 Dec 2026), USD per million tokens:

| Model | Input | Cache write (5 min) | Cache hit | Output |
|---|---|---|---|---|
| Haiku 5.5 (prompt ≤ 100k tokens) | 0.10 | 0.125 | 0.01 | 0.50 |
| Haiku 5.5 (prompt > 100k tokens) | 0.50 | 0.625 | 0.05 | 2.50 |
| Sonnet 5.5 | 2 | 2.50 | 0.10 | 10 |

The minimum cacheable prompt is 512 tokens for both models, and a 5-minute cache is refreshed each time it is used. The starting rate-limit tier allows 4,000 requests per minute; cache reads do not count toward the input-token limit.

## 4. Owns

```
packages/knockouts/                    # @qualifly/knockouts
├── src/
│   ├── index.ts
│   ├── language.ts                    # English detection (7.1)
│   ├── skip-list.ts                   # non-screening patterns (7.3)
│   ├── places.ts                      # place names → ISO codes and regions (7.6)
│   ├── raw-schema.ts                  # what the LLM returns (5.3)
│   ├── map-conditions.ts              # raw → core Condition, consistency checks (7.6)
│   ├── prompts/{question,description}.ts   # system prompts + PROMPT_VERSION
│   ├── classify-question.ts           # 7.4
│   ├── prefilter.ts                   # description sentence pre-filter (7.5)
│   ├── extract-description.ts         # 7.5
│   ├── overrides.ts                   # applies overrides.json (7.8)
│   ├── posting-conditions.ts          # loadPostingConditions (5.5, 7.7)
│   └── normalize.ts                   # normalizeAll (7.9)
├── overrides.json                     # human decisions, reviewed in PRs (Q11)
└── test/
packages/evals/                        # @qualifly/evals
├── data/
│   ├── gold-questions.jsonl           # ≥ 300 labeled form questions
│   ├── gold-descriptions.jsonl        # ≥ 40 full descriptions with labeled requirements
│   ├── gold-titles.jsonl              # 300 labeled titles (IT or not)
│   └── language.jsonl                 # ~30 descriptions labeled en / other
├── recorded/<prompt-version>/<item-hash>.json   # recorded model responses for offline runs
├── LABELING_GUIDE.md
├── src/{score,run,calibrate,report}.ts
└── test/
apps/jobs/src/commands/normalize.ts
packages/db/migrations/<timestamp>_normalization.sql
.github/workflows/evals.yml
```

Amendments to Spec 00 made by this spec (Spec 00 becomes **Approved (amended)**):

| Where | Change |
|---|---|
| `questions` | `condition` (one) becomes `conditions` (array, Q2); add `method`, `attempts`, `last_error` |
| `postings` | add `language` |
| `NormalizationStatus` | add `skipped` (non-English, Q21) |
| `llm_usage` | add `cache_write_tokens`, `cache_read_tokens` |
| `settings` | add `llm.concurrency` (8), `normalize.max_minutes` (45) |
| `@qualifly/core` `LocationCondition` | add `allowedSubdivisions` (ISO 3166-2, e.g. `US-CA`) **(R3 default)**: forms such as "must reside in CA, NY, TX" can't be expressed by country alone, and dropping the states would produce wrong passes |
| `@qualifly/platform` LLM client | prompt caching of the system prompt; cache tokens recorded and priced; `costUsd` takes cache tokens |

## 5. Interfaces

### 5.1 Core changes (`@qualifly/core`)

```ts
export const LocationCondition = ConditionBase.extend({
  type: z.literal("location"),
  allowedCountries: z.array(CountryCode),
  allowedRegions: z.array(Region),
  /** ISO 3166-2, e.g. "US-CA", "CA-ON", "GB-SCT". Empty = whole countries. */
  allowedSubdivisions: z.array(z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/)),
  excludedCountries: z.array(CountryCode),
});
```

### 5.2 LLM client changes (`@qualifly/platform`)

```ts
export interface CompleteJsonRequest<S extends z.ZodType> {
  /* existing fields … */
  /** Send `system` as one text block with cache_control { type: "ephemeral" } (5-minute cache). */
  cacheSystem?: boolean;
}
export interface ModelPrice {
  input: number; output: number; cacheWrite: number; cacheRead: number;
  longContext?: { threshold: number; input: number; output: number; cacheWrite: number; cacheRead: number };
}
export function costUsd(price: ModelPrice, t: { input: number; output: number; cacheWrite: number; cacheRead: number }): number;
```

- The transport returns `cacheWriteTokens` and `cacheReadTokens` from the API's `usage.cache_creation_input_tokens` and `usage.cache_read_input_tokens`; `llm_usage` stores them.
- The long-context threshold compares the **total** prompt (input + cache write + cache read), as the pricing page states.
- Opus keeps its entry with cache prices at 1.25× and 0.1× of input (the same ratio as Haiku and Sonnet); it is not used by Spec 02.
- `completeJson` may also return the model id actually used: `completeJsonWithMeta` returns `{ value, model }` so callers can store it. The budget guard, retries and Zod validation are unchanged.

### 5.3 What the LLM returns (`raw-schema.ts`)

The LLM never produces ISO codes or final conditions. It returns places as written, and code maps them (Q6b).

```ts
export const RawPlaces = z.object({
  countries: z.array(z.string()),   // as written: "United States", "UK", "Deutschland"
  regions: z.array(z.string()),     // as written: "EU", "EMEA", "LATAM", "worldwide"
  subdivisions: z.array(z.string()) // as written: "California", "Ontario", "Greater London"
});

export const RawCondition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("work_authorization"), countries: z.array(z.string()).min(1), mode: z.enum(["any", "all"]) }),
  z.object({ type: z.literal("sponsorship"), sponsorshipAvailable: z.boolean().nullable() }),
  z.object({ type: z.literal("location"), allowed: RawPlaces, excludedCountries: z.array(z.string()) }),
  z.object({ type: z.literal("timezone"), timezones: z.array(z.string()), utcWindow: z.object({ startMinute: z.number().int(), endMinute: z.number().int() }).nullable(), minOverlapHours: z.number().nullable() }),
  z.object({ type: z.literal("onsite"), mode: z.enum(["onsite", "hybrid", "relocate"]), locations: z.array(z.string()) }),
  z.object({ type: z.literal("min_experience"), years: z.number(), skill: z.string().nullable() }),
  z.object({ type: z.literal("degree"), minLevel: z.enum(["bachelor", "master", "phd"]), field: z.string().nullable(), equivalentAccepted: z.boolean() }),
  z.object({ type: z.literal("certification"), names: z.array(z.string()).min(1), mode: z.enum(["any", "all"]) }),
  z.object({ type: z.literal("clearance"), level: z.string(), country: z.string() }),
  z.object({ type: z.literal("salary"), range: z.object({ min: z.number().nullable(), max: z.number().nullable(), currency: z.string(), period: z.enum(["year", "month", "hour"]) }).nullable() }),
  z.object({ type: z.literal("start_date"), maxNoticeDays: z.number().int() }),
  z.object({ type: z.literal("language"), language: z.string(), minLevel: z.enum(["A1","A2","B1","B2","C1","C2"]).nullable() }),
  z.object({ type: z.literal("other_required"), requiredAnswer: z.enum(["yes", "no"]) }),
]);

/** Form question classification. */
export const RawQuestionResult = z.object({
  isScreening: z.boolean(),                 // false: identity, links, marketing, free-form essays
  conditions: z.array(RawCondition).max(4), // empty when not screening or when nothing is stated
  confidence: z.number().min(0).max(1),
  note: z.string().max(200).nullable(),     // short reason, kept for review; never shown to users
});

/** Description extraction. */
export const RawDescriptionResult = z.object({
  requirements: z.array(z.object({
    quote: z.string().min(1).max(500),      // must be an exact quote of the given text (7.5)
    strength: z.enum(["required", "preferred"]),
    conditions: z.array(RawCondition).min(1).max(4),
    confidence: z.number().min(0).max(1),
  })).max(20),
});
```

### 5.4 Classification entry points

```ts
export interface NormalizeDeps {
  db: Db; llm: LlmClient; settings: Settings; log: Logger;
  now?: () => Date; overrides?: Override[];
}
export function classifyQuestion(deps: NormalizeDeps, q: QuestionRow): Promise<QuestionOutcome>;
export function extractDescription(deps: NormalizeDeps, posting: PostingRow): Promise<DescriptionOutcome>;
export function normalizeAll(deps: NormalizeDeps, opts?: NormalizeOptions): Promise<NormalizeStats>;

export interface NormalizeOptions {
  limit?: number;            // max postings this run (manual trials)
  postingId?: string;        // one posting
  reclassify?: boolean;      // 7.10
  maxMinutes?: number;       // default: settings normalize.max_minutes (45)
}
```

### 5.5 What Spec 03 and Spec 05 read

```ts
export interface PostingConditions {
  postingId: string;
  status: NormalizationStatus;         // pending | done | failed | budget_paused | skipped
  language: "en" | "other" | null;
  items: Array<{
    questionId: string;
    source: "form" | "description";
    required: boolean;                 // form: the form's required flag; description: always true
    questionStatus: QuestionStatus;    // classified | needs_review | pending
    sourceText: string;                // exact question label or description sentence
    condition: Condition | null;       // null when the question has no conditions or is not yet classified
    superseded: boolean;               // 7.7
  }>;
}
export function loadPostingConditions(db: Db, postingIds: string[]): Promise<Map<string, PostingConditions>>;
```

A question with several conditions appears as several items (one per condition). A question with none appears once with `condition: null`. Spec 03 treats `needs_review`, `pending` and `skipped` as **unknown**, never as pass or fail.

### 5.6 Overrides (`packages/knockouts/overrides.json`, Q11)

```ts
export const Override = z.object({
  textHash: z.string(),
  source: ConditionSource,
  text: z.string(),                  // for humans reading the file
  isScreening: z.boolean(),
  conditions: z.array(Condition),    // final, core format
  note: z.string(),
  decidedAt: z.string().date(),
});
```

### 5.7 Jobs command

| Command | Arguments | job_runs.kind |
|---|---|---|
| `normalize` | `--limit N`, `--posting <id>`, `--reclassify` | `normalize` |

## 6. Data

### 6.1 Migration `<timestamp>_normalization`

Generated after rebasing on `main` (D31).

| Table | Change |
|---|---|
| `questions` | drop `condition`; add `conditions jsonb` (nullable; array of core `Condition` once classified); add `method text` (`skip_rule` · `override` · `llm_small` · `llm_large`, null while pending); add `attempts integer not null default 0`; add `last_error text` |
| `postings` | add `language text` (`en` · `other` · null until detected) |
| `llm_usage` | add `cache_write_tokens integer not null default 0`, `cache_read_tokens integer not null default 0` |
| `settings` | insert `llm.concurrency` = 8 and `normalize.max_minutes` = 45 (`ON CONFLICT DO NOTHING`) |

`knockout_type` stays: the type of the question's first condition, for filtering; null when it has none. `NormalizationStatus` gains `skipped` (a TypeScript type; the column is text).

### 6.2 What Spec 02 writes

| Table | Writes |
|---|---|
| `questions` | for form questions: `conditions`, `knockout_type`, `confidence`, `status`, `method`, `model`, `prompt_version`, `classified_at`, `attempts`, `last_error`. Inserts description requirements as rows with `source = 'description'`, `field_type = null`, `options = null` |
| `posting_questions` | links description requirements to their posting (`required = true`, `position` = order in the description); replaced for that posting when its description is re-extracted |
| `postings` | `language`, `normalization_status` |
| `llm_usage` | through `LlmClient` |
| `job_runs` | through `runJob` |

Spec 02 never changes Spec 01's columns (`text`, `field_type`, `options`, `text_hash`) or form links.

### 6.3 Description requirement rows

- `text` = the **whole kept sentence** that contains the model's quote, whitespace-collapsed (D35). A partial quote is never the key: "This role is remote" from "…within the EU or UK." and from "…within the US only." must not become one row with one posting's conditions.
- `text_hash` = sha256 hex of `"description\n" + lower-cased, whitespace-collapsed sentence`. Identical boilerplate across postings is one row (Q8).
- Several items the model returns for one sentence are one row with their conditions merged (lowest confidence).
- If the row already exists and is `classified` or `needs_review`, it is reused as is: the new extraction only links it.

## 7. Behaviour and rules

### 7.1 Language (Q21)

`detectLanguage(text)` is code only: it counts common English function words ("the", "and", "you", "with", "to", "of", "for", "our", "we", "is", "are", "will", "in") among the first 100 words of the description: a posting that opens in English is English, even when the rest is in another language (D40; was 400 words). At least 12% English function words means `en`; fewer than 40 words means `en` (too short to judge, and forms on these boards are English); otherwise `other`. The threshold is checked against `language.jsonl` (≥ 95% correct) **(R3 default)**.

- `other`: `postings.language = 'other'`, `normalization_status = 'skipped'`. No LLM call. Spec 05 shows "Not analysed: posting not in English".
- A form question is classified only if at least one English posting links to it.

### 7.2 Order of work in a run (Q13, Q23)

1. Detect language for postings with `language = null`.
2. Select English postings with status `pending` or `budget_paused`, ordered remote first (`remote = true`, then null, then false), then newest `first_seen_at` first.
3. For each posting: classify its pending form questions (shared across postings, so most are already done), then extract its description if not yet extracted, then set `normalization_status = 'done'`.
4. Up to `llm.concurrency` (8) LLM calls run at once.
5. Stop when `normalize.max_minutes` (45) is reached: unfinished postings stay as they are for tomorrow.
6. If `LlmClient` throws `LLM_BUDGET_EXHAUSTED` or `LLM_PAUSED`: stop starting new work, finish nothing more, set every remaining selected posting to `budget_paused`, and end the run as succeeded with `budgetPaused: true`. The next run picks them up (they are selected again).

A posting is `done` when every form question linked to it is `classified` or `needs_review` and its description extraction has finished (with or without requirements). A posting whose extraction failed 3 times is `failed`.

### 7.3 Skip list (Q6a, Q22)

Code patterns, case-insensitive, applied **only** to `field_type` in (`text`, `textarea`, `file`) and never to selects:

- names: first, last, legal, preferred, full name; pronouns
- contact: email, phone, address line, city (alone), zip or postal code
- links: LinkedIn, GitHub, website, portfolio, Twitter/X, personal site, blog
- marketing: "how did you hear", "referred by", "referral", "who referred you"
- follow-ups: "if other, please specify", "if yes, please explain", "anything else", "additional information"
- documents: résumé, CV, cover letter, transcript, work sample upload

A match is stored as `status = 'classified'`, `method = 'skip_rule'`, `conditions = []`, `confidence = 1`, no LLM call. Each pattern has a test, and the eval asserts that no gold item with a condition matches the skip list.

### 7.4 Classifying a form question (Q5)

1. If an override exists for `(text_hash, source)`: apply it (`method = 'override'`, `confidence = 1`, `status = 'classified'`) and stop.
2. If the skip list matches: as 7.3.
3. Haiku 5.5 (`model: "small"`, `cacheSystem: true`, `maxOutputTokens: 1,200` (was 600, which cut off replies listing 50 states), purpose `classify_question`) with the question prompt (7.11). Input: label, required flag, field type and options (at most 80 options; longer lists are cut with a note "…and N more", and the count is passed).
4. Map and check the result (7.6). A mapping or consistency failure is treated like a failed call.
5. If `confidence ≥ llm.confidence_threshold` (0.7 until calibrated, Q17): store as `classified`, `method = 'llm_small'`.
6. Otherwise Sonnet 5.5 (`model: "large"`, purpose `classify_question_large`), same prompt. If its confidence is ≥ the threshold: `classified`, `method = 'llm_large'`. If not: `needs_review` with the Sonnet result stored (shown as unknown until a human decides).
7. A failed call (provider error, or invalid JSON after the client's one retry, or a mapping failure): `attempts += 1`, `last_error` set, status stays `pending`. After 3 failed runs: `needs_review` (Q20).

`isScreening = false` with conditions present is a contradiction: treated as a mapping failure.

### 7.5 Extracting requirements from a description (Q3, Q4)

1. **Pre-filter** (`prefilter.ts`, code): split `description_text` into lines, then lines into sentences. Keep a sentence if it matches any requirement pattern: years/yrs of experience, degree/bachelor/master/PhD/diploma, authorized/authorization/eligible to work/right to work/citizen/permanent resident/green card/visa/sponsor, located/based in/reside/residency/must live, remote within/only, time zone/timezone/hours/overlap/EST/PST/CET/GMT/UTC, on-site/onsite/in office/hybrid/relocate/relocation/commute, clearance/TS/SCI/secret/export control/ITAR, fluent/fluency/proficient/native/language names, certified/certification/license, salary/compensation/pay range/$/€/£ with numbers, notice period/start date/available to start, and (added after the gold-set labeling showed the first list missed about 21% of real requirement sentences) office, in person, a line starting with "Location:", the word remote, degree abbreviations (BSc, BEng, MSc, BA, BS, MS), graduating, start immediately, shift, "following countries/locations". Keep at most 60 sentences and 6,000 characters (first ones win). If nothing matches, the posting has no description requirements and no LLM call is made.
2. Haiku 5.5 (`classify` purpose `extract_description`, `cacheSystem: true`, `maxOutputTokens: 1,500`) with the description prompt and the kept sentences, numbered.
3. For each returned requirement, code checks:
   - the `quote`, whitespace-collapsed, is a substring of the kept text (otherwise dropped and counted as `quoteRejected`; the model must not invent text); the row is stored under the whole kept sentence containing it (6.3, D35), and the prompt asks for whole sentences;
   - every place string the model wrote in a condition (countries, regions, subdivisions, excluded countries, clearance country) appears in that sentence as whole words, case-insensitive (otherwise dropped and counted as `quoteRejected`, D35);
   - `strength = 'preferred'` → dropped (not a knockout);
   - conditions map and pass the consistency checks (7.6), otherwise that requirement is dropped and counted.
4. Sentences whose requirement confidence is below the threshold are re-sent **one at a time** to Sonnet 5.5 as a single sentence (purpose `extract_description_large`), which keeps escalation cheap; every valid required item Sonnet returns for the sentence is kept. Still below → stored as `needs_review`. Counted in `requirementsEscalated`.
5. Store each requirement as a description row (6.3) and link it.
6. A failed extraction call is retried on the next run; after 3 failed runs the posting is `failed` (its form questions still count).

### 7.6 Mapping and consistency checks (Q6b, Q6c)

`places.ts` holds static tables (no dependency):

- country names, common aliases and native names → ISO 3166-1 alpha-2 (e.g. "USA", "U.S.", "United States of America", "America" → `US`; "UK", "Great Britain", "England" → `GB`);
- region words → `Region` (`EU`, `EEA`, `UK`, `NA`, `LATAM`, `APAC`, `EMEA`, `MENA`, `WORLDWIDE`; "North America", "Americas" → `NA`; "anywhere", "globally", "worldwide" → `WORLDWIDE`);
- US states and territories, Canadian provinces and territories, and the four UK nations → ISO 3166-2;
- language names → ISO 639-1; currency names and symbols → ISO 4217.

Rules:

- Any place, language or currency that does not map makes the whole item a **mapping failure** (never guessed). For a question it is retried and then reviewed (7.4); for a description requirement it is dropped and counted.
- Exception: `allowed.subdivisions` entries that are not a state, province or UK nation ("Greater London", "Bay Area") are kept out of the condition, and the item's confidence is capped at the threshold minus 0.01, so it goes to Sonnet and then review if still unsure.
- A location condition must list at least one country, region or subdivision; a subdivision implies its country.
- `min_experience.years` 0–40; `start_date.maxNoticeDays` 0–365; `timezone.utcWindow` minutes 0–1439; salary `min ≤ max` when both are set.
- `sourceText` is set by code: the form question's label, or the description quote. `source` is set by code.
- The question's `confidence` is the model's confidence after these caps. Each stored condition carries the same confidence.

### 7.7 Form vs description precedence (Q3, Q18)

Computed when reading (`loadPostingConditions`), not stored: a description condition is `superseded` when the same posting has a classified form condition of the same `type` that is **at least as specific** (D37). Both stay in the result, so pages can show both sentences; Spec 03 ignores superseded items for verdicts.

Per type, the form condition does **not** supersede the description one when:

| Type | Not superseded when |
|---|---|
| `sponsorship` | the form's `sponsorshipAvailable` is null (only asked) and the description states it ("we do not sponsor") |
| `location` | the description allows a country, region or subdivision the form doesn't list, names subdivisions while the form allows whole countries ("must reside in CA, TX or NY" vs a form allowing the US), or excludes a country the form doesn't |
| `work_authorization` | the description names a country the form doesn't |
| `min_experience` | the description asks for more years |
| `degree` | the description asks for a higher level |
| `language` | the languages differ, or the description states a CEFR level the form doesn't (or a higher one) |
| `timezone` | the form states no zone, window or overlap and the description does |
| `salary` | the form has no range and the description has one |
| any other type | never: the form wins |

### 7.8 Overrides (Q11)

`overrides.json` is validated with `Override` when `normalize` starts; an invalid file fails the run before any LLM call. Overrides are applied before the skip list and the LLM, and re-applied on every run to questions whose stored `method` is not `override` or whose stored conditions differ from the file, so a merged or edited override takes effect the next day; a row decided by a removed entry goes back to `pending` (§14 note 33). The run summary lists up to 50 `needs_review` questions (text, current best guess, hash) for Osama to decide in a PR.

### 7.9 Run stats

`normalize` records in `job_runs.stats`:

`postingsSelected, postingsDone, postingsSkippedLanguage, postingsFailed, questionsClassified, questionsSkipRule, questionsOverride, questionsEscalated, questionsNeedsReview, questionsFailedAttempts, descriptionsExtracted, descriptionsNoCandidates, requirementsStored, requirementsDroppedPreferred, quoteRejected, mappingFailures, llmCalls, llmCostUsd, budgetPaused, timeLimitHit, durationMs`.

`llmCostUsd` is summed from `llm_usage` rows of this job run.

### 7.10 Prompt versions and re-classification (Q12)

Each prompt file exports `PROMPT_VERSION` (e.g. `question-2026-12-19.1`). Questions store the version used. Changing a prompt never re-classifies automatically. `normalize --reclassify` sets questions with `method` in (`llm_small`, `llm_large`) and an older `prompt_version` back to `pending` (and their postings back to `pending`), and only runs when the live eval for the current prompt versions has passed: the evals workflow writes `packages/evals/recorded/<version>/PASSED` with the scores, and the command refuses without that file.

### 7.11 Prompts

Both system prompts are longer than 512 tokens (so caching applies) and contain: the 13 knockout types with one definition and two real examples each; the rule to record only what the text states (unstated fields null, e.g. `sponsorshipAvailable: null` when the form only asks); that answer options are evidence (a list of US states plus "not in the US" means a location condition allowing the US); that "preferred" is not required; that places are copied as written; the JSON shape. The question prompt adds: identity, links, marketing and free-form motivation questions are `isScreening: false`. The description prompt adds: quote exactly, one requirement per sentence, at most 20.

### 7.12 Daily workflow

`crawl.yml` gets a step **after crawl and before retention**: `normalize`, with `ANTHROPIC_API_KEY` given only to that step. It runs `if: always()` after a successful seed, so a failed crawl still lets yesterday's postings be normalized; when the secret is empty, the step prints a notice and exits 0. The job `timeout-minutes` rises from 90 to 150. A manual single-board run skips it.

## 8. Evals (`packages/evals`)

### 8.1 Gold sets (Q9, Q14)

| File | Size | Content |
|---|---|---|
| `gold-questions.jsonl` | ≥ 300 | Real form questions from production: ≥ 15 per knockout type where production has them, ≥ 60 non-screening. Each: text, field type, options, expected `isScreening` and conditions (core format, no confidence or sourceText), `reviewed` flag, note |
| `gold-descriptions.jsonl` | ≥ 40 | Full English descriptions from production (all four ATS, at least 8 each), each with every hard requirement sentence and its conditions |
| `gold-titles.jsonl` | 300 | Random stored titles, each labeled IT or not IT, with the expected track if IT |
| `language.jsonl` | ~30 | Descriptions labeled `en` or `other` |

Claude drafts every label from production data following `LABELING_GUIDE.md`, in a review sheet. Osama reviews every title and language row; question and description rows he does not review himself count as reviewed when 5 independent labeling agents agree unanimously, and splits go to him (D39, `reviewedBy` on each row). Only rows with `reviewed: true` count toward the gate. Until all rows are reviewed, the eval reports scores but marks the result **provisional** and does not block.

### 8.2 Scoring (Q16, Q17)

- **Type accuracy:** an item is correct when its set of condition types equals the gold set (both empty counts as correct). Gate: **≥ 90% overall**, **≥ 80% for each type** with at least 15 gold items (types with fewer are reported, not gated).
- **Key fields:** for items whose types match: countries, regions and subdivisions (as sets), work-authorization mode, `sponsorshipAvailable`, years, degree level, language and level, clearance country, onsite mode, `requiredAnswer`. Gate: **≥ 85%** of compared fields.
- **Descriptions:** requirement recall and precision by type per posting, and **pre-filter recall**: the share of gold requirement sentences that survive the pre-filter. Gate: **≥ 95%** **(R3 default)**.
- **Language:** ≥ 95% correct.
- **Titles:** precision and recall of `itTrack` against `gold-titles.jsonl`. Reported only; target ≥ 95% precision for the later Spec 01 amendment.
- **Calibration:** `calibrate` finds the lowest threshold at which items with confidence at or above it are at least **95% type-correct**, and prints it. The chosen value goes into the `llm.confidence_threshold` setting through a migration and is recorded in §13.

### 8.3 Running

- `pnpm --filter @qualifly/evals eval --recorded`: replays `recorded/<version>/*.json`; a missing recording fails. Runs in normal CI with no network and no secret.
- `pnpm --filter @qualifly/evals eval --live`: calls the real models through `LlmClient` (with its cap), refreshes the recordings, writes `report.md` and, if the gate passes on a fully reviewed set, `PASSED`.
- `.github/workflows/evals.yml`: on pull requests touching `packages/knockouts/**` or `packages/evals/**`, and on manual dispatch. Runs `--live` with `ANTHROPIC_API_KEY`, posts the report to the job summary, fails below the gate (or skips with a notice when the secret is absent). Its estimated cost is $0.10–0.30 a run.

## 9. Edge cases and failure modes

| Case | Behaviour |
|---|---|
| Question asked by many postings | Classified once; every posting reuses it |
| Same sentence in many descriptions | One row, many links |
| Model invents a quote | Dropped (`quoteRejected`) |
| Place name the tables don't know | Mapping failure: question retried then reviewed; requirement dropped |
| "Greater London", "Bay Area" | Kept out of the condition; confidence capped so it goes to Sonnet, then review |
| Form only asks "Do you require sponsorship?" | Sponsorship condition with `sponsorshipAvailable: null` |
| "5+ years required, 7 preferred" | One requirement: 5 years; the preferred part is dropped |
| Non-English posting | Skipped, no LLM call, shown as not analysed |
| Monthly cap reached | Run stops cleanly, remaining postings `budget_paused`, next month continues |
| Anthropic outage | Questions stay pending (attempts counted), postings not finished; next day retries |
| Prompt changed | Nothing re-classified until the live eval passes and `--reclassify` is run |
| A question with 300 options (countries) | First 80 sent with a count; long country lists usually mean "where do you live", which is a location question without a stated restriction unless the label says so |
| `overrides.json` invalid | Run fails before any LLM call |
| No `ANTHROPIC_API_KEY` | Workflow step exits 0 with a notice; nothing changes |

## 10. Non-functional requirements

- Estimated LLM spend: about $4 for the first backlog (≈ 4,000 question calls, ≈ 14,000 description calls, ~10% escalations), then about $1–2 a month. The monthly cap in `LlmClient` (`llm.monthly_cap_usd`, $8 since D36, leaving room inside the $10 credit for live evals) is the hard limit.
- A daily run stays within 45 minutes of LLM work; the workflow within 150 minutes.
- No new external dependency: language detection, pre-filter, place tables, scoring are written in the packages.
- Logs never contain descriptions or full prompts; `last_error` and notes are truncated to 200 characters.
- `packages/knockouts` imports no Node-only module except where it reads `overrides.json` (a static JSON import), so Spec 06 can call `classifyQuestion` from a Worker.

## 11. Acceptance criteria

- [ ] Migration `<timestamp>_normalization` applies cleanly after Spec 01's and passes `check:migrations`.
- [ ] `LocationCondition` has `allowedSubdivisions`; all existing core tests still pass.
- [ ] The LLM client sends a cached system block when asked, records cache tokens, and prices them (tests with the fake transport).
- [ ] Skip-list patterns classify the production top-20 non-screening questions without an LLM call, and match no gold item that has a condition.
- [ ] Place tables map every place in the gold sets; an unknown place causes a mapping failure, not a guess.
- [ ] With a fake LLM: a question goes Haiku → Sonnet → `needs_review` by confidence; failures are retried and reviewed after 3 runs; overrides win.
- [ ] Description extraction keeps only exact quotes and required items; Sonnet escalation sends single sentences.
- [ ] `loadPostingConditions` returns items with `superseded` set correctly for a posting with both form and description conditions of one type.
- [ ] Non-English postings are `skipped` without an LLM call.
- [ ] Budget exhaustion stops the run cleanly and marks the rest `budget_paused`; the next run continues them.
- [ ] The 45-minute limit stops cleanly.
- [ ] `normalize` records the 7.9 stats and the needs-review list in the summary.
- [ ] Evals: `--recorded` runs in CI; scoring, gate and calibration are covered by unit tests on a small synthetic set; `evals.yml` reviewed.
- [ ] Gold sets drafted and handed to Osama for review (the gate becomes binding once all rows are reviewed).
- [ ] CI green: Biome, types, tests (database tests with `TEST_DATABASE_URL`), licence check, secret scan.

## 12. Test plan

- Unit: language detection (on `language.jsonl`), skip list, places, raw→core mapping and every consistency rule, pre-filter (sentence splitting, caps, recall on the gold sentences), quote check, prompt sizes (> 512 tokens by a rough count), cost with cache tokens.
- With the fake `LlmClient` and Postgres: the routing in 7.4 and 7.5, retries and review, overrides, precedence, budget pause, time limit, posting status transitions, stats.
- Evals: scoring and calibration on a synthetic set with known answers; recorded replay.
- Production verification (after Osama adds the key): `normalize --limit 50`, check conditions for known questions (Pulumi's state-of-residence and sponsorship questions), spend in `llm_usage`, then the full daily run.

## 13. Decisions made in the grilling session

| # | Decision |
|---|---|
| Q1 | Spec 02 owns classification, description extraction, evals and `normalize`; verdicts in Spec 03, pages in Spec 05 |
| Q2 | A question can carry several conditions (`conditions` array); `knockout_type` is the main type (amends Spec 00) |
| Q3 | Descriptions of every posting on all four ATS; form conditions take precedence over description ones of the same type |
| Q4 | Code pre-filter of requirement sentences plus prompt caching; the eval measures what the pre-filter misses |
| Q5 | Haiku 5.5 first, Sonnet 5.5 below the threshold, `needs_review` if still unsure; nothing guessed |
| Q6 | Code decides: skip list, place-name mapping to ISO codes, consistency checks |
| Q7 | Answer options are evidence; only conditions are stored; unstated parts stay unknown; Spec 03 decides verdicts |
| Q8 | Description requirements are question rows with their exact sentence, de-duplicated |
| Q9 | Claude drafts gold labels against a written guide; Osama reviews every row (amended by D39: unanimous 5-agent consensus for question and description rows he does not review) |
| Q10 | Live eval only on prompt or classifier changes; recorded responses elsewhere |
| Q11 | Human decisions in `overrides.json`, applied by code, changed through PRs |
| Q12 | Re-classification only by explicit command after the live eval passes |
| Q13 | Daily after the crawl, remote and newest first, clean pause at the cap |
| Q14 | Title-precision set in the evals; filter fix later as a measured Spec 01 amendment |
| Q15 | Osama adds $10 of credit and the `ANTHROPIC_API_KEY` secret before production verification |
| Q16 | Gate on condition types (90% overall, 80% per type) plus 85% on key fields |
| Q17 | Confidence threshold calibrated so accepted items are ≥ 95% correct |
| Q18 | Form vs description: both kept; description marked superseded |
| Q19 | One item per LLM call, with caching |
| Q20 | Failed calls retried on later runs; review after 3 failures |
| Q21 | **Only English postings are processed** (Osama's change) |
| Q22 | Skip list as patterns, free-text fields only, tested against the gold set |
| Q23 | Stop after 45 minutes or the cap; continue the next day |
| Q24 | Keep the original LLM design (not rules-only or a free model) |
| R3 defaults | `allowedSubdivisions` on location conditions; precedence computed at read time; Sonnet escalation of single description sentences; pre-filter recall gate 95%; language-detection heuristic and threshold; workflow timeout 150 minutes |

## 14. Implementation notes (20 Dec 2026)

Choices made while building, for review. None changes a decision in §13.

1. **Extra column `postings.normalization_attempts`** (integer, default 0) in the `normalization` migration. §7.5 step 6 ("after 3 failed runs the posting is `failed`") needs a per-posting counter that survives between runs, and §6.1 had none. It is reset to 0 on a successful extraction and by `--reclassify`.
2. **Migration** `20261219141648_normalization` is drizzle-generated (the `condition` → `conditions` prompt answered "create", so `condition` is dropped, not renamed; no code ever wrote it) with the two settings rows appended by hand (`ON CONFLICT DO NOTHING`).
3. ~~**`temperature`** is a new optional field of `CompleteJsonRequest` and the transport.~~ Removed on 20 Dec 2026: the 5.5 models reject the parameter (`400 temperature: Extra inputs are not permitted`), which failed every call of the first live eval. Requests use the provider's default sampling. `completeJsonWithMeta` is a required method of `LlmClient`; `costUsd(price, input, output)` keeps working next to the new `costUsd(price, tokens)`.
4. **Prices** are the §3 table as written. Note: Sonnet's cache hit there ($0.10) is 0.05× of input, not the 0.1× ratio §5.2 mentions for Opus; Opus is priced at 1.25× / 0.1× ($5 / $0.40).
5. **Pre-filter patterns** were extended after the gold-set labeling found ~21 % of real requirement sentences missed (coordinator, 19 Dec 2026): `office`, `in person`, `remote`, `shift`, a line starting `Location:`, degree abbreviations (BSc, BEng, MSc, BA, BS, MS), `graduat…`, `start immediately` / `immediate start`, `following countries|locations`. Degree abbreviations are matched **case-sensitively** so "200 ms" or "bs" are not kept; §7.5 is being updated by the coordinator.
6. **Skip list safety veto:** a free-text label that also contains a screening word (authorized, sponsor, visa, citizen, reside, located, relocate, salary, years, degree, notice, time zone, country, "city and state", on-site, hybrid, fluent, certified, licence…) is never skipped, so "If located in the US, in what city and state do you reside?" still reaches the classifier. Follow-up patterns are anchored at the start of the label ("If yes/other …, please …", "Please specify").
7. **Place tables** are generated once from Node's ICU data (`scripts/generate-places-data.mjs`: 250 countries with English and native names, 184 ISO 639-1 languages, ISO 4217 currencies) plus hand-written aliases, regions, 57 US states/DC/territories, 13 Canadian provinces/territories and 4 UK nations. Not mapped on purpose (ambiguous, so they go to review): "Europe", "South America", a bare `$`, "dollars", "pounds", "rupees", "IST", "AST", "BST". Code expansions: EU/EEA in a work-authorization condition → member states (`mode: any`); "US time zones" → the four continental US zones; a region word written as a country (or the reverse) is moved to the right list; `CST` means US Central.
8. **Timezones** map to IANA names (abbreviations, whole-hour `UTC±h` → `Etc/GMT∓h`, valid IANA names); an unknown zone is a mapping failure like an unknown place.
9. **Question without a named country** ("authorized to work in the country where this job is located"): the prompt and the labeling guide use `other_required` with `requiredAnswer: "yes"`, because `work_authorization` needs at least one country and questions are shared across postings.
10. **Unknown subdivision** ("Greater London"): the prompt asks the model to put it in `subdivisions` with its country, so code can keep it out of the condition and cap the confidence (§7.6). If nothing known is left, the location condition is a mapping failure.
11. **A mapping failure on Haiku's answer is not escalated** to Sonnet: §7.4 treats it like a failed call (attempt counted, retried next run, review after 3). A failed Sonnet call after a low-confidence Haiku answer is also a failed attempt.
12. **Description escalation** sends the kept sentence that contains the quote (not just the quote) to Sonnet; the result is stored under the first pass's quote, so one sentence is one row. If Sonnet calls it preferred or finds nothing, it is dropped; if the Sonnet call fails, Haiku's guess is stored as `needs_review`. Sonnet's description calls use 600 output tokens.
13. **Quote check** allows only whitespace collapsing and straight/curly quote and dash normalisation; a quote spanning two kept sentences is accepted.
14. **Language** is detected only for postings with `language = null` (§7.2 step 1); an edit to a posting does not re-detect it. `other` postings become `skipped` only when `pending` or `budget_paused`.
15. **Selection:** closed postings are not excluded (§7.2 does not say so). `--posting <id>` processes that posting whatever its status (manual diagnosis) if it is English; an unknown id fails with `POSTING_NOT_FOUND`.
16. **A posting with a pending form question stays `pending`** even when its description was extracted; its description is re-extracted next run (idempotent: links are replaced), because there is no "extracted" marker.
17. **Shared questions:** one in-run promise per question, so a question linked to many postings is classified once even with 8 workers. Concurrency: `llm.concurrency` workers, each processing postings sequentially, plus a semaphore around the client.
18. **Time limit** is checked before each posting is started; postings in flight finish.
19. **`--reclassify`** also clears the reset questions' conditions, and requires `PASSED` for **both** current prompt versions (`recorded/<question-version>/PASSED` and `recorded/<description-version>/PASSED`). Description rows reset to `pending` are filled in when their sentence is extracted again.
20. **Stats:** `questionsReset` is added to §7.9. `questionsOverride` includes overrides re-applied at the start of the run. `llmCalls` is the number of `llm_usage` rows of the run (retries included).
21. **Needs-review list** shows all `needs_review` questions in the database (oldest first, up to 50, with the total), not only this run's.
22. **Evals data format** is defined in `packages/evals/LABELING_GUIDE.md` and `README.md` (one JSON object per line, `//` comments allowed). `packages/evals/data/` starts empty; `--recorded` with no data exits 0 with a message. The synthetic fixtures live in `packages/evals/test/fixtures/`.
23. **Eval exit codes:** 0 passed / provisional / nothing to evaluate / no recordings yet for the current prompt versions (code-only parts are still scored); 1 binding gate failure, malformed data, a missing recording, or a failed live run; 2 usage or configuration error. "A missing recording fails" applies once recordings exist for a prompt version; before the first live run CI would otherwise fail as soon as gold data lands.
24. **Gate binds** only when every row is reviewed and every set has its spec size (300 / 40 / 300 / 25 for "~30"). A failed item counts as wrong; a `needs_review` item counts with its stored best guess. Description recall/precision are reported, not gated. Gold items whose condition matches the skip list fail the gate. Unmapped places are visible in the question mistakes; the tables themselves are tested with real strings (all of Pulumi's state options, aliases, native names).
25. **Evals live run** uses the guarded client; without `DATABASE_URL` it uses an in-memory usage store capped at `EVAL_MAX_USD` (default $1, new in `.env.example`), so evals.yml needs only `ANTHROPIC_API_KEY`. evals.yml uploads `recorded/` and `report.md` as an artifact with `actions/upload-artifact@v4` (the only action not already used in the repo; Dependabot keeps it current), because the job cannot push: recordings and `PASSED` reach the repo by committing them from the artifact or from a local `--live` run.
26. **CI** runs `pnpm --filter @qualifly/evals eval --recorded --no-report` after the tests.
27. **Biome** ignores `packages/evals/data` and `packages/evals/recorded`; `packages/evals/report.md` is git-ignored.


### Added by the coordinator before review (20 Dec 2026)

- **Gold drafts imported.** `packages/evals/data/*.jsonl` hold the labeling agent's drafts (432 questions, 46 descriptions, 300 titles, 33 language items), converted by `scripts/import-drafts.ts`, every row `reviewed: false`. Question `textHash` values are computed with Spec 01's `questionTextHash` and match production. The language set holds full descriptions, not the first 600 characters, so detection is measured on what it really reads.
- **Language detection:** a posting that announces an English version ("English version below/follows") counts as English. Measured on `language.jsonl`: 93.9% before, 100% after. Reading the whole text in 200-word chunks was tried and scored lower (English boilerplate at the end of French and Spanish postings).
- **Policy P1 is open.** The question prompt labels "authorized to work in the country where this job is located" as `other_required: yes`; the draft gold set labels it informational. Osama decides in the review sheet; prompt, guide and gold are aligned before the gate counts (`LABELING_GUIDE.md` §9).

### Review fixes (20 Dec 2026)

28. **Description rows keyed by the whole sentence (D35).** See §6.3 and §7.5. Prompt versions are now `question-2026-12-20.1` and `description-2026-12-20.1` (the description prompt asks for whole sentences; the shared text says to add a city's country only when the text or options name it, since descriptions must not carry places the sentence doesn't contain).
29. **Work authorization over a bloc** (EU/EEA) is always `mode: "any"`; `"all"` with a bloc plus another country or bloc is a mapping failure.
30. **Ambiguous places are a mapping failure, never a guess:** upper-case two-letter tokens that are both an ISO country and a US/Canadian subdivision code (CA, IN, DE, GA, PA, AL, AR, CO, ID, LA, MA, MD, ME, MN, MO, MT, NC, NE, SC, SD, VA, …; US territories such as PR are the same place either way and stay mapped), and names that are both a country and another country's state ("Georgia") in `countries`, `excludedCountries` or work authorization. In `subdivisions`, a two-letter code is the state ("CA" = California); the name "Georgia" is US-GA only next to another US state.
31. **Provider-wide failures stop the run (D36 context).** An authentication or permission error (401/403), a credit or billing error (400/402 whose message mentions credit balance or billing), or the 5th transport failure in a row in one run stops the run like a budget pause: no attempt is counted for the failure that triggers the stop, every unfinished selected posting becomes `budget_paused`, the run succeeds with `providerStopped: true` and `stopReason`, and the summary shows a "Normalize stopped early" line. The up to 4 transport failures before the 5th are still counted against their items (each needs 3 failed runs to reach review). The guarded client now puts `{ transport: true, status }` in an `LLM_FAILED` raised by the transport (`isTransportFailure`, `isProviderAccountError` in `@qualifly/platform`).
32. **`failed_attempts`:** a question sent to review by its 3rd failed run gets `method = 'failed_attempts'`; `--reclassify` resets those (whatever their prompt version) and resets every `failed` posting to `pending` with its attempts cleared.
33. **Overrides stay in step with the file:** an entry is re-applied when the stored conditions differ (an edited entry; compared key-order-independently), and rows decided by an override whose entry was removed go back to `pending` (their postings too) and are classified again. `isScreening` has no column; an entry's effect is its conditions. New stat `overridesRemoved`.
34. **Calibration** uses Haiku's first-pass answer of every LLM-classified gold question (`QuestionDecision.firstPass`, also available from recordings), since the threshold decides whether that answer is accepted.
35. **Pre-filter recall** counts a gold sentence as kept only when one kept sentence contains all of it.
36. **Re-queued postings:** a posting with `language = 'other'` that Spec 01 re-queued (`pending`) is detected again. Failed-extraction counts are tied to the content: a new column `postings.normalization_attempted_at` (migration `20261220024242_normalization_fixes`) records when the last failure was counted, and failures counted before the posting's `last_changed_at` (set by Spec 01 on every content change) no longer count. This was the simplest correct option: Spec 01 doesn't need to change, and a per-hash counter would need two columns.
37. **Monthly cap $8 (D36):** live eval runs without `DATABASE_URL` don't write `llm_usage`, so the production cap is lowered from $10 to $8 to keep evals inside the $10 credit: the same migration runs `UPDATE settings SET value = '8' WHERE key = 'llm.monthly_cap_usd' AND value = '10'` (a value already changed by hand is kept) and `SETTING_DEFAULTS` is 8. `EVAL_MAX_USD` stays $1 per run.
38. **New stats** in §7.9: `requirementsEscalated`, `providerStopped`, `stopReason`, `overridesRemoved` (with `questionsReset` from note 20). The first item of note 10 is superseded by note 28: in descriptions, a city's country is added only when the sentence names it.


## Changelog

| Date | Change |
|---|---|
| 19 Dec 2026 | Approved after Rounds 1 and 2 (Q1–Q24) |
| 19 Dec 2026 | §7.5 pre-filter patterns extended after the gold-set draft measured a 21% miss rate with the first list |
| 20 Dec 2026 | Built. Implementation notes in §14 |
| 20 Dec 2026 | Review fixes: description rows keyed by the whole sentence (D35), provider-wide stops and $8 cap (D36), precedence by specificity (D37); notes 28–38 in §14 |
| 20 Dec 2026 | Gold set settled: Osama's review, 5-agent consensus (D39), policies P1–P9 with P1 and P7 changed, language judged on the first 100 words, an equipment pattern in the pre-filter (D40). Prompts bumped to `question-2026-12-20.2` and `description-2026-12-20.2` |
| 20 Dec 2026 | First live evals. Round 1 failed every call (the 5.5 models reject `temperature`, now removed); round 2 scored 84.5% type accuracy; round 3 (`question-2026-12-20.4`, `description-2026-12-20.4`: confirmed policies in the prompt, 1,200 output tokens for questions, mapping fixes) passed the gate: type accuracy 94.7%, key fields 97.0%, every gated type ≥ 86.8%, Osama-reviewed rows 76.5% (reported). About $0.39 a run |
| 20 Dec 2026 | Production trial: `normalize --limit 50` took 55 s, 71 calls, $0.052, no failures; 121 postings skipped as not English. Threshold set to 0.55 (D41) |
| 20 Dec 2026 | Cheaper evals (D42): the live eval runs in fill mode, the round-3 recordings and `PASSED` are committed, CI replays them; the threshold default and a migration move to 0.55 (D41); the pre-filter drops LinkedIn `#LI-` tags |
| 22 Dec 2026 | Cost cuts after the first full run ($0.0016 a posting): no Sonnet (D44, `llm.escalate`), sentence numbers in description replies (D45, `description-2026-12-22.1`), more place aliases, and `topMappingErrors` in the normalize stats |
| 22 Dec 2026 | After the second full run (4,701 postings, $0.00038 each): 8 provider retries (D46), unclear salary currency stored as null (D47) |
