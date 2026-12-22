# Qualifly build log

A public, dated record of what was built, what broke and what it cost. Newest first. Every number here comes from production job runs, the eval reports or the pull requests linked. Decisions are numbered as in [`DECISIONS.md`](DECISIONS.md).

How the work is done: every module gets a written spec, settled in a "grill-me" Q&A session before any code. AI agents then build it in parallel, one per spec. An independent review agent checks each pull request, and nothing reaches `main` without a pull request that Osama merges.

---

## 22 Dec 2026 · Cutting the cost per posting in half

The first full production run (21 Dec) cost **$0.0016 a posting**. At that rate the remaining backlog would have needed about $18, more than double the $8 monthly cap. Normalization was paused while three changes went in ([#18](https://github.com/osamafayyaz78/Qualifly/pull/18)):

- **No Sonnet calls (D44).** Re-checking low-confidence answers with the larger model was 55% of the cost. Below-threshold items now go to review with the small model's answer. Measured for free by replaying recorded answers: question accuracy 93.5% (94.0% with Sonnet), above the 90% gate.
- **Sentence numbers instead of quotes (D45).** The model now names the sentence a requirement comes from instead of copying it. Copied quotes were a third of the output, and long descriptions hit the output limit (263 failed calls in the first run). Description recall rose from 87.6% to 89.7%.
- **Mapping fixes** for place names seen in production ("GRC", "Isreal", "Eastern Time (EST)"), and each run now records its most common mapping errors.

Dependabot's weekly updates were merged too ([#16](https://github.com/osamafayyaz78/Qualifly/pull/16), [#17](https://github.com/osamafayyaz78/Qualifly/pull/17)).

## 21 Dec 2026 · First full run, and evals that cost $0

- **First full normalize run:** 2,811 postings in 45 minutes, 5,865 questions classified, 6,915 requirements extracted, $4.46. GitHub fired the daily schedule 9.6 hours late. The once-a-day guard (D38) means a late run is harmless.
- **Paid evals only when they must run (D42, [#14](https://github.com/osamafayyaz78/Qualifly/pull/14)).** The live eval replays every model answer it has already recorded and pays only for new or changed calls. A full run cost about $0.40; a code-only change now costs $0.00.
- **A sharper cache key (D43, [#15](https://github.com/osamafayyaz78/Qualifly/pull/15)).** A LinkedIn commenter asked whether a model swap could replay stale answers. It could: the key held the model tier, not the model. Replay now also checks the model that answered and the request settings. Nothing had to be re-recorded.

## 20 Dec 2026 · The classifier meets real data

- **A gold set worth trusting (D39, D40, [#12](https://github.com/osamafayyaz78/Qualifly/pull/12)).** 432 real application questions, 46 job descriptions, 300 job titles and 33 language samples. Osama reviewed the titles, the language samples and the disputed rows. Five independent AI agents labeled the rest blind, and a label counted only when all five agreed (399 of 419 questions). Accuracy on Osama's own rows is reported separately, because AI grading AI can share blind spots.
- **Live evals, run by run:**
  - Run 1: 0 of 417 calls succeeded. The new models reject the `temperature` parameter, and the client sent it on every request. $0 spent, one bug found.
  - Run 2: 84.5% question accuracy. Below the 90% gate.
  - Run 3: 89.4%, after writing nine labeling policies into the prompt.
  - Run 4: **94.7%, gate passed**, every question type above 86%.
- **Calibration (D41).** A confidence threshold of 0.55 keeps at least 95% of accepted answers correct, which sends fewer items to the larger model.
- **Production trial:** 50 postings in 55 seconds for $0.052.

## 19–20 Dec 2026 · Ingestion live (Spec 01)

- The daily crawl reads 584 public company job boards (Greenhouse, Lever, Ashby, Workable) through their official APIs ([#6](https://github.com/osamafayyaz78/Qualifly/pull/6), [#7](https://github.com/osamafayyaz78/Qualifly/pull/7)). It keeps IT roles, stores their application questions and saves raw snapshots.
- Day 2: 575 boards read, 53 new postings, 583 snapshots, no failures. The 9 boards that moved are disabled automatically after a week.
- A once-a-day guard and a later schedule followed after GitHub delayed the first scheduled run by 5 hours (D38, [#11](https://github.com/osamafayyaz78/Qualifly/pull/11)).

## 12–17 Dec 2026 · Foundation (Spec 00)

- Cloudflare Workers (Astro + Hono), Neon Postgres, R2 storage, GitHub Actions for CI, deploys and jobs ([#1](https://github.com/osamafayyaz78/Qualifly/pull/1), [#4](https://github.com/osamafayyaz78/Qualifly/pull/4)).
- Migration safety checks in CI (D31), a health endpoint, secret scanning and a protected `main`.
