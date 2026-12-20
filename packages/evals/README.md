# @qualifly/evals

The accuracy gate for Spec 02 (§8): labeled gold sets, scoring, calibration and recorded model responses. Node only.

```sh
pnpm --filter @qualifly/evals eval --recorded   # replay recorded/<prompt-version>/*.json; no network, no secret (runs in CI)
pnpm --filter @qualifly/evals eval --live       # real models through LlmClient; refreshes recordings, writes report.md
```

Options: `--data <dir>` (default `data/`), `--recorded-dir <dir>` (default `recorded/`), `--report <file>` (default `report.md`, not committed) or `--no-report`, `--threshold <0..1>` (default 0.7, the `llm.confidence_threshold` default).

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

`.github/workflows/evals.yml` runs `--live` on pull requests touching `packages/knockouts/**` or `packages/evals/**` (skips with a notice without the secret), posts `report.md` to the job summary, and uploads `recorded/` and the report as the `eval-recordings` artifact. Commit the refreshed recordings (and `PASSED`) from that artifact, or run `--live` locally with the key and commit them.

`--live` without `DATABASE_URL` caps the run at `EVAL_MAX_USD` (default $1) with an in-memory usage store, so that spend is not in `llm_usage` (the production cap is $8 of the $10 credit for this reason, D36); with `DATABASE_URL` it uses the production settings and records spend in `llm_usage` under the monthly cap.
