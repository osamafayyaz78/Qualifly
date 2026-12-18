# @qualifly/jobs

Command-line jobs run by GitHub Actions: `pnpm --filter @qualifly/jobs start <command> [args]`.

- **Registration point:** `src/commands/index.ts`, one line per command.
- Every run inserts a `job_runs` row, updates it with status and stats at the end, and appends a Markdown summary to `$GITHUB_STEP_SUMMARY`.
- Environment is validated by `JobsEnv` in `src/context.ts`.
- A command that must fail its run but keep its stats throws `JobFailure(message, stats)`; it can add Markdown sections to the summary with `ctx.addSummary`.

| Command | What it does |
|---|---|
| `healthcheck` | Database query, settings read, and an R2 put/get/delete round trip |
| `seed` | Upserts the company seed list (Spec 01) |
| `crawl [--board ats:slug] [--recheck-questions]` | Crawls every enabled board (Spec 01); fails the run when more than 20 % of attempted boards failed |
| `retention` | Clears descriptions of postings closed more than 90 days ago (Spec 01) |
