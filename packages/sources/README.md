# @qualifly/sources

Ingestion (Spec 01): reads the public job-board APIs of Greenhouse, Lever, Ashby and Workable once a day, keeps IT roles only, and records postings, their changes, Greenhouse application questions and raw snapshots.

Web-safe: nothing here imports a Node-only module except `src/contract-check.ts` (a CLI) and the tests, so Spec 06 can call `crawlBoard` from a Worker. A test enforces this.

| Export | Use |
|---|---|
| `crawlAll(deps, opts)` | Every enabled board of every enabled ATS (`sources.<ats>.enabled`), 6 boards at a time; returns the §7.10 stats and one outcome per board |
| `crawlBoard(deps, company, opts)` | One board: fetch, snapshot to R2, fetch Greenhouse questions, sync in one transaction. Never throws for a board problem, only for a database error |
| `seedCompanies(db, entries?)` | Upserts `seed/companies.json` (578 boards); never deletes, never changes `enabled` |
| `runRetention(db, now?)` | Clears `description_text` 90 days after a posting closed |
| `tooManyBoardsFailed(stats)` | The 20 % rule the `crawl` command uses to fail a run |
| `CONNECTORS` | One `Connector` per ATS; every response is checked with a Zod schema |
| `createHttpClient(opts)`, `buildUserAgent(contact)` | Polite HTTP: 4 requests per host, 250 ms apart (Workable: 1 at a time, 1 s apart), retries with backoff and `Retry-After`, 20 s timeout |
| `itTrack(title)` | Port of `prototypes/it-filter.js`; equal to it on the 3,000-title parity set |
| `htmlToText`, `normalizeEmploymentType`, `remoteFromText` | Text helpers used by the connectors |
| `contentHash`, `questionTextHash`, `questionSetHash` | sha256 via Web Crypto |

Raw snapshots go to `raw/{ats}/{board_slug}/{YYYY-MM-DD}/jobs.json.gz` and, for Greenhouse, `questions.json.gz` (`{ "<jobId>": <response> }`).

## Commands

Run by `apps/jobs` (`seed`, `crawl [--board ats:slug] [--recheck-questions]`, `retention`) from `.github/workflows/crawl.yml` daily at 09:17 UTC (`crawl` skips itself if a crawl already succeeded that UTC day; `--force` overrides).

```sh
pnpm --filter @qualifly/sources contract-check   # live check of one board per ATS (weekly in CI)
```

## Tests

- `test/fixtures/` holds recorded real API responses; they are excluded from Biome so they stay byte-identical. No test touches the network.
- `*.db.test.ts` need `TEST_DATABASE_URL` and are skipped without it. Each file creates its own throwaway database (and drops it), so the tests can count rows and crawl "all enabled boards" without seeing other packages' data.

## Adding a board

Add an entry to `seed/companies.json` (`name`, `ats`, `slug` as the ATS spells it, `staffing`, `source`). The next daily run inserts it. A board that fails 7 runs in a row disables itself and is listed in the run summary.
