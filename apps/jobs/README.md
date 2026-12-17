# @qualifly/jobs

Command-line jobs run by GitHub Actions: `pnpm --filter @qualifly/jobs start <command> [args]`.

- **Registration point:** `src/commands/index.ts`, one line per command.
- Every run inserts a `job_runs` row, updates it with status and stats at the end, and appends a Markdown summary to `$GITHUB_STEP_SUMMARY`.
- Environment is validated by `JobsEnv` in `src/context.ts`.

| Command | What it does |
|---|---|
| `healthcheck` | Database query, settings read, and an R2 put/get/delete round trip |
