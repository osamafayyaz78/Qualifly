# @qualifly/knockouts

Normalization (Spec 02): turns stored application-form questions and job descriptions into core `Condition`s. The LLM structures text; code decides everything else — the skip list, place-name mapping, quote checks, confidence routing, precedence and budgets.

Web-safe: no Node-only import (`overrides.json` is a static JSON import), so Spec 06 can call `classifyQuestion` from a Worker. A test enforces this.

| Export | Use |
|---|---|
| `normalizeAll(deps, opts)` | The daily run (§7.2): overrides → `--reclassify` reset → language → English `pending`/`budget_paused` postings, remote first then newest → their pending form questions (each classified once per run) → their description. Returns the §7.9 stats |
| `classifyQuestion(deps, q)` / `decideQuestion(ctx, q)` | Override → skip list → Haiku → Sonnet below `llm.confidence_threshold` → `needs_review`. `decide*` touches no database (the evals replay it); `classify*` also stores the result and the attempts rule (3 failed runs → `needs_review`) |
| `extractDescription(deps, posting)` / `decideDescription(ctx, text)` | Pre-filter → Haiku on the numbered kept sentences → exact-quote, `required` and mapping checks → low-confidence items re-sent one sentence at a time to Sonnet → de-duplicated `questions` rows (`source = 'description'`) linked to the posting |
| `loadPostingConditions(db, ids)` | What Specs 03 and 05 read: one item per condition, `superseded` computed at read time (§7.7) |
| `formCoversDescription(form, desc)` | D37: a description condition is superseded only by a form condition of its type that is at least as specific |
| `listNeedsReview(db, limit)` | Questions awaiting a human decision, for the run summary |
| `detectLanguage(text)` | English detection by function-word share (§7.1) |
| `matchSkipList(q)` | Non-screening free-text/file questions (§7.3); never applied to selects |
| `prefilter(text)`, `findQuote(quote, kept)` | Requirement-sentence pre-filter (60 sentences / 6,000 characters) and the exact-quote check |
| `mapConditions(raw, ctx)` | Raw LLM output → core `Condition`s with every consistency rule of §7.6 |
| `countryCode`, `regionCode`, `subdivisionCode`, `languageCode`, `currencyCode`, `timezoneNames` | The static tables in `src/places.ts` (+ `src/places-data.ts`, generated from ICU by `scripts/generate-places-data.mjs`) |
| `QUESTION_PROMPT_VERSION`, `DESCRIPTION_PROMPT_VERSION` | Stored on every LLM-classified row; bump on any prompt change |

## Rules worth knowing

- **Nothing is guessed.** A place, language, currency or time zone the tables don't know fails the whole item (question: retried, then reviewed; description requirement: dropped and counted). Exception: an unknown subdivision ("Greater London") is kept out of the condition and the confidence is capped just below the threshold, so it goes to Sonnet and then review.
- Deliberately ambiguous words are not mapped: "Europe", "South America", a bare `$`, "dollars", "rupees", "IST", "AST", "BST". A human decision for such an item goes into `overrides.json`.
- "US time zones" expands to the four continental US zones; EU/EEA work authorization expands to the member states (`mode: "any"`).
- Description rows are keyed by the **whole kept sentence** containing the model's quote (D35), and every place in their conditions must appear in that sentence.
- Ambiguous tokens ("CA", "IN", "DE", "Georgia", …) are a mapping failure in country fields; in `subdivisions` a two-letter code is the state, and "Georgia" is US-GA only next to other US states.
- A posting whose description extraction fails 3 runs in a row is `failed` (counter: `postings.normalization_attempts`, reset when Spec 01 changes the posting after the last counted failure); a non-English posting is `skipped` with no LLM call, and detected again if Spec 01 re-queues it.
- A question that fails 3 runs goes to `needs_review` with `method = 'failed_attempts'`; `--reclassify` resets those and every `failed` posting.
- On `LLM_BUDGET_EXHAUSTED` / `LLM_PAUSED`, an auth/credit error, or 5 transport failures in a row (D36), the run stops starting work, marks every unfinished selected posting `budget_paused`, and succeeds with `budgetPaused: true` (and `providerStopped`, `stopReason`).

## Overrides

`overrides.json` holds human decisions (Q11), changed only through pull requests:

```json
[
  {
    "textHash": "<questions.text_hash from the run summary>",
    "source": "form",
    "text": "Are you at least 18 years of age?",
    "isScreening": true,
    "conditions": [
      { "type": "other_required", "questionText": "x", "requiredAnswer": "yes", "source": "form", "sourceText": "x", "confidence": 1 }
    ],
    "note": "Age check; always yes for adults",
    "decidedAt": "2026-12-20"
  }
]
```

`source`, `sourceText` (and `questionText`) are rewritten from the stored question and `confidence` is set to 1. The file is validated when `normalize` starts; an invalid file fails the run before any LLM call. Overrides are re-applied every run to questions whose method is not `override` or whose stored conditions differ from the file; rows decided by a removed entry go back to `pending`.

## Stats (`job_runs.stats`)

`questionsClassified` counts questions accepted from the LLM this run; `questionsSkipRule` and `questionsOverride` the code decisions (including overrides re-applied at the start); `questionsEscalated` the Sonnet calls for questions; `questionsFailedAttempts` failed attempts; `requirementsEscalated` description sentences sent to Sonnet; `overridesRemoved` rows reset because their override was removed; `providerStopped` / `stopReason` an early stop; `mappingFailures` covers questions and description requirements; `llmCalls` and `llmCostUsd` are summed from this run's `llm_usage` rows. `questionsReset` is the number reset by `--reclassify`.

## Tests

`*.db.test.ts` need `TEST_DATABASE_URL` and create their own throwaway database. Everything uses a scripted LLM behind the real budget guard (`test/helpers.ts`); no test calls a model.
