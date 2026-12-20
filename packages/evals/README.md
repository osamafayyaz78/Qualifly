# @qualifly/evals

The accuracy gate for Spec 02 (§8): labeled gold sets, scoring, calibration and recorded model responses. Node only.

```sh
pnpm --filter @qualifly/evals eval --recorded   # replay recorded/<prompt-version>/*.json; no network, no secret (runs in CI)
pnpm --filter @qualifly/evals eval --live       # fill mode: replays recorded calls, pays only for new or changed ones
pnpm --filter @qualifly/evals eval --live --full  # re-record every call (about $0.40)
```

Options: `--data <dir>` (default `data/`), `--recorded-dir <dir>` (default `recorded/`), `--report <file>` (default `report.md`, not committed) or `--no-report`, `--threshold <0..1>` (default 0.55, the `llm.confidence_threshold` default since D41).

## Exit codes

| Code | When |
|---|---|
| 0 | The gate passed; or the result is **provisional** (some row not reviewed, a set missing or below its spec size); or there is no gold data yet ("nothing to evaluate"); or no recordings exist yet for the current prompt versions (the LLM parts are skipped with a notice, the code-only parts are still scored) |
| 1 | The gate failed on a fully reviewed set; a gold file is malformed; a recording is missing (some recordings exist for the version but not this item's call); a live call could not be made |
| 2 | Usage or configuration error: unknown argument, or `--live` without `ANTHROPIC_API_KEY` |

## Data (`data/`, one JSON object per line)

The format is in [LABELING_GUIDE.md](LABELING_GUIDE.md). Blank lines and lines starting with `//` are ignored; `id` defaults to `<set>-<line>`; `reviewed` defaults to false.

| File | Row |
|---|---|
| `gold-questions.jsonl` | `{"id","text","fieldType","options":[labels]\|null,"required"?,"isScreening","conditions":[GoldCondition],"reviewed","note"?,"textHash"?}` |
| `gold-descriptions.jsonl` | `{"id","ats","company"?,"title"?,"postingId"?,"descriptionText","requirements":[{"sentence","conditions":[GoldCondition]}],"reviewed","note"?}` |
| `gold-titles.jsonl` | `{"id"?,"title","isIt","track":ItTrack\|null,"reviewed","note"?}` |
| `language.jsonl` | `{"id"?,"text","language":"en"\|"other","reviewed","note"?}` |

`GoldCondition` is a core `Condition` without `source`, `sourceText` and `confidence` (and without `questionText` for `other_required`).

## What is scored

| Metric | Gate |
|---|---|
| Type accuracy: the item's set of condition types equals the gold set (both empty is correct; a failed item is wrong; the stored best guess counts for `needs_review`) | ≥ 90 % overall; ≥ 80 % per type with ≥ 15 gold items |
| Key fields of type-matched items (countries/regions/subdivisions as sets, work-authorization mode, `sponsorshipAvailable`, years, degree level, language and level, clearance country, onsite mode, `requiredAnswer`) | ≥ 85 % |
| Pre-filter recall: gold requirement sentences that one kept sentence contains in full | ≥ 95 % |
| Language detection on `language.jsonl` | ≥ 95 % |
| Gold items with a condition that the skip list would skip | 0 |
| Description recall and precision by type per posting; IT title precision/recall/track accuracy | reported |
| Calibration on Haiku's first-pass answers: lowest threshold at which accepted items are ≥ 95 % type-correct | printed |

Scores are computed on every row; the gate **binds** only when every row of every set is reviewed and each set has its spec size (300 / 40 / 300 / 25). Until then the result is provisional and never blocks.

## Recordings and PASSED

`recorded/<prompt-version>/<item-hash>.json` holds every call one gold item needed (purpose, tier, prompt hash, validated response, model id). The item hash covers the model input, so editing a gold row's text or options needs a new live run. A live run whose gate passes on a fully reviewed set writes `recorded/<version>/PASSED` (JSON with the scores) for both prompt versions; `normalize --reclassify` refuses without it.

### Keeping paid runs to a minimum (D42)

A call is replayed only when its recording has the same purpose, tier and prompt hash (system prompt plus user message), was answered by the model ID now configured for that tier (`DEFAULT_MODELS`), and, when recorded, used the same request settings (output-token limit, caching). A prompt edit without a version bump, a model swap or a new token limit therefore re-records instead of replaying stale answers. So:

- **Free:** any change that does not alter what is sent to the model: mapping, scoring, the report, gold labels (expected answers), titles, language rows. CI's `--recorded` replay scores these against the gate on every pull request.
- **Paid, only for the calls that changed:** a gold row's input (text, options, description), a pre-filter change that alters the sentences sent for some descriptions, a threshold that escalates items never escalated before.
- **Paid in full, about $0.40, once:** a prompt change (bump `PROMPT_VERSION`), a model change, or a request-parameter change.

`.github/workflows/evals.yml` runs `--live` (fill mode) on pull requests touching `packages/knockouts/**`, `packages/evals/**` or `packages/platform/src/llm.ts`, and skips with a notice without the secret. It restores recordings from `eval-recordings/<pr-branch>` first, pushes any new ones back there, posts `report.md` to the job summary and uploads the `eval-recordings` artifact. Copy `packages/evals/recorded/` from that branch into the pull request (and `PASSED` once the gate passes): from then on CI replays it for free. Batch prompt changes into one pull request, and fix free things (mapping, gold labels) before touching the prompt.

`--live` without `DATABASE_URL` caps the run at `EVAL_MAX_USD` (default $1) with an in-memory usage store, so that spend is not in `llm_usage` (the production cap is $8 of the $10 credit for this reason, D36); with `DATABASE_URL` it uses the production settings and records spend in `llm_usage` under the monthly cap.
