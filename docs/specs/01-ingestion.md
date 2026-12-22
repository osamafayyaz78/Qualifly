# Spec 01: Ingestion

**Status:** Approved (18 Dec 2026). Wave 1. Owner of `packages/sources`.

Grilled with Osama on 18 Dec 2026 (Round 1, Q1–Q18, all accepted). The few remaining Round 2 points were decided with the recommended answer at Osama's request to start building; they are marked **(R2 default)** and can be changed in review.

## 1. Purpose and scope

Spec 01 fills the database with first-hand IT job postings. Once a day it reads every enabled company job board through the public APIs of Greenhouse, Lever, Ashby and Workable, keeps IT roles only, and records what each board shows:

- postings, with plain-text descriptions, location, remote flag, department and employment type;
- when each posting was first seen, last changed, closed and reopened (`posting_events`);
- Greenhouse application questions with their answer options, ready for Spec 02 to classify;
- the raw API responses, compressed in R2 for 30 days.

It also owns the seed list of companies, the daily GitHub Actions workflow, the retention job and a weekly check that the four APIs still look the way the code expects.

## 2. Out of scope

- Classifying questions or extracting requirements from descriptions (Spec 02). Spec 01 only stores Greenhouse form questions and sets `normalization_status = 'pending'`.
- Repost detection: setting `reposted_from_id` and writing `reposted` events (Spec 04, Q13).
- Eligibility ("US only", "EMEA"): a knockout condition decided by Spec 02 (Q10).
- Boards submitted by users, and on-demand indexing of a pasted link (Spec 06). Spec 06 reuses `crawlBoard` from this package.
- Supplementary remote job boards (4dayweek, Arbeitnow, Jobicy, RemoteOK, HN). Later spec (Q3).
- SmartRecruiters and Recruitee (Release 2, after a terms review).
- Any page or API route.

## 3. Depends on

- **Spec 00**: `@qualifly/core` (ATS, ItTrack, `HttpUrl`, `newId`, `newShortId`, `slugify`, `AppError`), `@qualifly/db` (schema, `createNodeDb`, query helpers), `@qualifly/platform` (`BlobStore`, `Settings`, `Logger`), `apps/jobs` runner and `job_runs`.
- GitHub secrets already set: `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `CRAWLER_CONTACT`.
- The four ATS public APIs listed in `docs/DATA_SOURCES.md`.

## 4. Owns

```
packages/sources/                       # @qualifly/sources
├── package.json, tsconfig.json, vitest.config.ts, README.md
├── seed/companies.json                 # the seed list (Q1)
├── src/
│   ├── index.ts                        # public exports (5.1–5.6)
│   ├── types.ts                        # SourceJob, SourceQuestion, Connector
│   ├── http.ts                         # polite HTTP client (Q8)
│   ├── html-to-text.ts                 # Q14
│   ├── it-filter.ts                    # port of prototypes/it-filter.js (Q17)
│   ├── normalize.ts                    # remote flag, employment type, location (Q9, Q10)
│   ├── hash.ts                         # content and question hashes (Q15, Q16)
│   ├── connectors/{greenhouse,lever,ashby,workable}.ts   # Q11
│   ├── sync.ts                         # write one board's result to the database (7.3–7.6)
│   ├── crawl.ts                        # crawlBoard + crawlAll (7.1, 7.2)
│   ├── seed.ts                         # seedCompanies (7.8)
│   ├── retention.ts                    # runRetention (7.9)
│   └── contract-check.ts               # weekly live check (11.3)
└── test/
    ├── fixtures/                       # recorded API responses (11.1)
    └── *.test.ts
apps/jobs/src/commands/{seed,crawl,retention}.ts   # thin wrappers, registered in commands/index.ts
packages/db/migrations/<timestamp>_ingestion.sql   # 6.1
.github/workflows/crawl.yml             # daily (Q4)
.github/workflows/contract-check.yml    # weekly (Q18)
```

Amendments to Spec 00 made by this spec (Spec 00 is marked **Approved (amended)**):

- `postings.department`, `postings.employment_type`; `questions.field_type`, `questions.options` (6.1).
- `@qualifly/core`: new enums `EmploymentType` and `QuestionFieldType`; `Posting` gains `department` and `employmentType`.
- `apps/jobs`: `JobFailure` (5.7), so a command can fail its run and still record its stats.

## 5. Interfaces

### 5.1 Enums added to `@qualifly/core`

```ts
export const EmploymentType = z.enum(["full_time", "part_time", "contract", "internship", "temporary"]);
export const QuestionFieldType = z.enum(["text", "textarea", "single_select", "multi_select", "boolean", "file", "other"]);
```

`Posting` (Spec 00 §5.4) gains `department: z.string().nullable()` and `employmentType: EmploymentType.nullable()`.

### 5.2 What a connector returns (`packages/sources/src/types.ts`)

```ts
export interface SourceJob {
  externalJobId: string;            // string even when the ATS uses numbers
  title: string;                    // whitespace collapsed
  location: string | null;          // primary first, then up to 5 more, joined with " / "
  remote: boolean | null;           // 7.4
  department: string | null;
  employmentType: EmploymentType | null;
  descriptionText: string | null;   // plain text, 5.4
  applyUrl: string;                 // must pass HttpUrl
  jobUrl: string;                   // must pass HttpUrl
  publishedAt: Date | null;
}

export interface SourceQuestion {
  externalQuestionId: string;       // Greenhouse field name, e.g. "question_35150276003"
  label: string;                    // trimmed, whitespace collapsed
  required: boolean;
  fieldType: QuestionFieldType;
  options: { label: string }[] | null;   // in the order the form shows them; null for free text
  position: number;                 // 0-based order among stored questions
}

export interface BoardResult {
  jobs: SourceJob[];
  invalidJobs: number;              // jobs dropped because a required field or URL was invalid
  rawBody: string;                  // response body exactly as received, for R2
}

export interface Connector {
  ats: ATS;
  /** Throws BoardFetchError (5.3) on any failure: HTTP, network, JSON or schema. */
  fetchBoard(slug: string, http: HttpClient): Promise<BoardResult>;
  /** Greenhouse only. Returns stored questions per 7.5 and the raw body. */
  fetchQuestions?(slug: string, externalJobId: string, http: HttpClient): Promise<{ questions: SourceQuestion[]; rawBody: string }>;
}

export const CONNECTORS: Record<ATS, Connector>;
```

Every API response is parsed with a Zod schema in its connector (`.passthrough()` objects, only the fields we read are required). A response that fails the schema is a board failure with `kind: "schema"`; nothing is stored from it.

### 5.3 HTTP client (`http.ts`, Q8)

```ts
export interface HostPolicy { concurrency: number; minGapMs: number }
export interface HttpClientOptions {
  userAgent: string;                         // see below
  fetchImpl?: typeof fetch;                  // tests inject fixtures here
  sleep?: (ms: number) => Promise<void>;     // tests inject a fake clock
  timeoutMs?: number;                        // default 20_000
  maxRetries?: number;                       // default 3
  hostPolicies?: Record<string, HostPolicy>; // default below
}
export interface HttpClient { getText(url: string): Promise<string> }
export function createHttpClient(opts: HttpClientOptions): HttpClient;

export class BoardFetchError extends Error {
  kind: "http" | "network" | "timeout" | "json" | "schema";
  status?: number;
}
```

- Default host policy: 4 concurrent requests and at least 250 ms between request starts per host.
- `apply.workable.com`: **1 concurrent, at least 1,000 ms apart.** Osama's November crawl hit Workable 429s with looser limits (`wk_429_unverified.json` in his local research); this tightens Q8 for that one host.
- Retries: on 429, 5xx, network errors and timeouts, up to 3 retries with backoff 1 s, 2 s, 4 s (±20 % jitter). A `Retry-After` header is honoured, capped at 60 s. A 429 pauses the whole host for that delay, so other boards on the same host wait too. 404 and other 4xx are not retried.
- User-Agent: `QualiflyBot/1.0 (+https://app.qualifly.workers.dev; <CRAWLER_CONTACT>)`; the contact part is left out when `CRAWLER_CONTACT` is unset.
- `Accept: application/json`. No cookies, no auth headers.

### 5.4 Text and filters

```ts
/** HTML (including HTML-escaped HTML, as Greenhouse sends) to plain text. 7.7 */
export function htmlToText(html: string): string;

/** Port of prototypes/it-filter.js; same tracks, same order, title only. */
export function itTrack(title: string): { track: ItTrack; core: boolean } | null;

export function normalizeEmploymentType(raw: string | null | undefined): EmploymentType | null;
export function remoteFromText(...parts: (string | null | undefined)[]): boolean | null;   // 7.4
```

### 5.5 Hashes (`hash.ts`)

```ts
/** sha256 hex (Web Crypto, so it also runs on Workers for Spec 06). */
export function contentHash(job: SourceJob, questionSetHash: string): Promise<string>;
export function questionTextHash(q: Pick<SourceQuestion, "label" | "fieldType" | "options">): Promise<string>;
export function questionSetHash(items: { textHash: string; required: boolean }[]): Promise<string>;  // "" for no questions
```

- `contentHash` covers, in this order, as a JSON array: `title`, `location`, `remote`, `department`, `employmentType`, `descriptionText`, `questionSetHash`. Nothing else (no ATS `updated_at`, no URLs, no `publishedAt`).
- `questionTextHash` covers `label` (trimmed, whitespace collapsed, case kept), `fieldType` and the option labels in order. Same wording with different options is a different question (Q16).
- `questionSetHash` covers the posting's questions in position order with their `required` flag.

### 5.6 Crawl, seed and retention entry points

```ts
export interface CrawlDeps {
  db: Db; blobs: BlobStore; settings: Settings; log: Logger; http: HttpClient;
  now?: () => Date;                      // tests
}
export interface CrawlOptions {
  only?: { ats: ATS; slug: string };     // one board (manual runs, Spec 06)
  recheckQuestions?: boolean;            // default: true on Mondays (UTC)
  boardConcurrency?: number;             // default 6
}
export interface BoardOutcome {
  companyId: string; ats: ATS; slug: string;
  status: "ok" | "failed" | "skipped";
  error?: string;
  disabledNow?: boolean;
  counts: { jobsSeen: number; nonIt: number; invalid: number; opened: number; edited: number;
            closed: number; reopened: number; questionsFetched: number; questionFailures: number };
}
export interface CrawlStats { /* see 7.10 */ }

export function crawlBoard(deps: CrawlDeps, company: Company, opts?: { recheckQuestions?: boolean }): Promise<BoardOutcome>;
export function crawlAll(deps: CrawlDeps, opts?: CrawlOptions): Promise<{ stats: CrawlStats; outcomes: BoardOutcome[] }>;
export function seedCompanies(db: Db, entries?: SeedEntry[]): Promise<{ inserted: number; updated: number; total: number }>;
export function runRetention(db: Db, now?: Date): Promise<{ descriptionsCleared: number }>;
```

`crawlBoard` never throws for a board problem: it records the failure (7.6) and returns `status: "failed"`. It throws only for a database error.

### 5.7 Jobs commands (`apps/jobs`)

| Command | Arguments | job_runs.kind |
|---|---|---|
| `seed` | none | `seed` |
| `crawl` | `--board <ats>:<slug>` (optional), `--recheck-questions` (optional) | `crawl` |
| `retention` | none | `retention` |

`JobFailure` (amends Spec 00's runner):

```ts
export class JobFailure extends Error { constructor(message: string, public stats: JobStats) }
```

`runJob` treats a thrown `JobFailure` as a failed run but stores its `stats` and renders its summary. `crawl` throws `JobFailure` when more than **20 %** of attempted boards failed, so the workflow goes red and GitHub emails Osama **(R2 default)**.

## 6. Data

### 6.1 Migration `<timestamp>_ingestion`

Generated with `pnpm db:generate` after rebasing on `main`, so it is newer than every migration there (D31).

| Table | Change |
|---|---|
| `postings` | add `department text` (nullable); add `employment_type text` (nullable; values from `EmploymentType`) |
| `questions` | add `field_type text` (nullable; values from `QuestionFieldType`; null for description-sourced questions written by Spec 02); add `options jsonb` (nullable; `[{ "label": string }]`) |

No other schema changes. Closing uses `postings.last_seen_at` and `companies.last_success_at`, which already exist.

### 6.2 What Spec 01 writes

| Table | Writes |
|---|---|
| `companies` | `seed` inserts and updates name and `is_staffing`; `crawl` updates `last_fetched_at`, `last_success_at`, `last_error`, `consecutive_failures`, `enabled` (auto-disable only) |
| `postings` | insert new IT postings; update fields, `content_hash`, `last_seen_at`, `last_changed_at`, `closed_at`, `it_track`, `normalization_status` |
| `posting_events` | `opened`, `edited`, `closed`, `reopened` only |
| `questions` | insert when `(text_hash, source='form', taxonomy_version)` is new, with `status='pending'`; never updates classification columns |
| `posting_questions` | replace a posting's rows when its question set changes |
| `job_runs` | through `runJob` |
| R2 | `raw/{ats}/{slug}/{YYYY-MM-DD}/jobs.json.gz` and, for Greenhouse, `.../questions.json.gz` (Q12) |

`taxonomy_version` is `KNOCKOUT_TAXONOMY_VERSION` from core. `source` is `form`.

### 6.3 Seed file (`packages/sources/seed/companies.json`)

```ts
export const SeedEntry = z.object({
  name: z.string().min(1),
  ats: ATS,
  slug: z.string().min(1),          // as the ATS spells it; matched case-insensitively
  staffing: z.boolean(),
  source: z.string(),               // where the entry came from, for audit
});
```

The first version had **578 boards** (Greenhouse 239, Ashby 221, Workable 61, Lever 57; 32 staffing), built from:

1. Osama's November 2026 research (`board_index.json`): 554 boards on the four ATS that answered with jobs, staffing flags included. One board was dropped because its Greenhouse company name belongs to another company (`xai` → "SpaceXSI").
2. The 35 confirmed boards in `prototypes/seed-companies.js` and its 10 Workable watch boards (25 of these were new).

On 19 Dec 2026, after the first crawl, six boards that had moved were replaced by where those companies hire now (Apollo.io → `ashby:apollo`, Thoughtworks → `ashby:thoughtworks`, A.Team → `ashby:a-team`, Udemy → `greenhouse:udemybedi`, Automattic → `workable:automattic`, Pressable → `workable:pressable`). The total stays 578: Greenhouse 235, Ashby 223, Workable 63, Lever 57. Boards with no current job system (Cursor, Exadel, RevStone) stay in the file and switch themselves off after 7 failed days (7.6); the replaced boards' rows do the same, since seeding never deletes.

`companies.board_slug` stores the slug as the ATS spells it (five Ashby boards use mixed case, e.g. `AgentMail`, and board names may be case-sensitive); the seed and `--board` match it case-insensitively. Uniqueness is `(ats, board_slug)` from Spec 00.

## 7. Behaviour and rules

### 7.1 Daily run (Q4)

`.github/workflows/crawl.yml`, cron `17 9 * * *` (09:17 UTC, 14:17 in Karachi; moved from 01:17 on 20 Dec 2026, D38) and a backup at `47 15 * * *` (15:47 UTC, D49), plus `workflow_dispatch` with inputs `board` (optional `ats:slug`), `recheck_questions` (boolean) and `force` (boolean).

**Once a day (D38).** GitHub delays scheduled runs under load (the first scheduled run started five hours late) and can drop them. So the `crawl` command skips itself, reading nothing, when a crawl already succeeded earlier the same UTC day; the run is recorded as succeeded with `stats.skipped = true` and the reason, and `/api/health` ignores skipped runs for `lastCrawlAt`. A single-board run (`--board`) is never skipped and never counts as the day's crawl; `--force` (the workflow's `force` input) overrides the guard for emergencies. One job, `timeout-minutes: 90`, `concurrency: { group: crawl, cancel-in-progress: false }`, three steps in order: `seed`, `crawl`, `retention`. Retention runs even if crawl failed (`if: always()` after seed succeeded). A manual run with `board` set skips `seed` and `retention`.

### 7.2 Crawl order

1. Load enabled companies whose ATS is enabled in settings (`sources.<ats>.enabled`). Companies of a disabled ATS count as `skipped`.
2. Crawl boards with up to 6 at once (host limits from 5.3 still apply).
3. For each board: fetch, write the raw body to R2, sync postings (7.3), then for Greenhouse fetch and sync questions (7.5).
4. A failed R2 write is logged and counted (`snapshotFailures`) but does not fail the board.

Lever: try `api.lever.co`; on 404 try `api.eu.lever.co` once **(R2 default)**. Lever responses are fetched with `?mode=json&skip=N&limit=100` until a page returns fewer than 100. The other three return the whole board in one response.

### 7.3 Syncing a board's postings

For each job in the response, after the IT filter (7.7):

| Situation | Action |
|---|---|
| Not in the database | Insert with `first_seen_at = last_seen_at = last_changed_at = now`, new `short_id` (retry up to 5 times on collision), `url_slug = slugify(company name) + "/" + slugify(title) + "-" + short_id`, `normalization_status = 'pending'`. Event `opened`. |
| Open, same `content_hash` | Set `last_seen_at = now`. |
| Open, different hash | Update the fields, `content_hash`, `last_changed_at`, `last_seen_at`, `it_track`; set `normalization_status = 'pending'`. Event `edited` with `details.changed` = the names of the fields that differ (`questions` when only the question set changed). `url_slug` is never changed, so links keep working. |
| Closed, seen again | Clear `closed_at`, set `last_seen_at`, apply any edit as above. Event `reopened` (with `details.changed` if fields changed; no separate `edited` event). |

Open postings of the board that are **not** in this response (Q6):

- If `last_seen_at` is earlier than the board's previous `last_success_at`, the posting was also missing from the previous successful fetch: set `closed_at = now`, event `closed`.
- Otherwise it is the first miss: do nothing.
- A board with no previous success never closes anything.

After a successful sync: `last_fetched_at = last_success_at = now`, `consecutive_failures = 0`, `last_error = null`. All writes for one board happen in one transaction.

A stored posting whose new title is no longer IT is closed with event `closed`, `details: { reason: "retitled_out_of_it", title }` (Q17). It is never deleted.

### 7.4 Remote flag (Q10)

First the ATS's structured field, then text, otherwise null:

| ATS | Structured |
|---|---|
| Ashby | `isRemote === true` or `workplaceType` "Remote" → true; `workplaceType` "OnSite" or "Hybrid" → false |
| Lever | `workplaceType` "remote" → true; "onsite" or "hybrid" → false; "unspecified" or missing → text |
| Workable | `telecommuting === true` → true; otherwise text |
| Greenhouse | metadata named "Location Type", "Workplace Type" or "Remote" if present; otherwise text from `location.name` and office names |

`remoteFromText`: any part matching `\bremote\b` → true; else any part matching `\bhybrid\b`, `\bon[- ]?site\b` or `\bin[- ]office\b` → false; else null. Example: Pulumi's "Senior Software Engineer, Agentic AI" has location "PST" and office "Remote" → true.

### 7.5 Greenhouse questions (Q5, Q16)

When: for a posting that was opened, reopened or edited in this run, and for every open Greenhouse posting on question-recheck runs (Mondays UTC, or `--recheck-questions`).

Request: `GET boards-api.greenhouse.io/v1/boards/{slug}/jobs/{id}?questions=true`.

Stored: only entries in `questions` that have a field whose `name` matches `^question_\d+$` (custom questions). Skipped: the standard fields (`first_name`, `last_name`, `preferred_name`, `email`, `phone`, `resume`, `resume_text`, `cover_letter`, `cover_letter_text`), all `location_questions` (on real boards these are a hidden latitude, longitude and a free-text "Location" box, not eligibility questions), `compliance` and `demographic_questions` (voluntary, never a knockout).

Field type mapping from the first `question_` field: `input_text` → text, `textarea` → textarea, `multi_value_single_select` → single_select, `multi_value_multi_select` → multi_select, `input_file` → file, anything else → other. A select whose only option labels are "Yes" and "No" is still `single_select`; Spec 02 decides meaning. `options` holds the `values[].label` list, or null when empty.

Sync: upsert each question into `questions` (insert if its `(text_hash, 'form', taxonomy)` is new), compute the new `questionSetHash`; if it differs from the stored set, replace the posting's `posting_questions` and recompute `content_hash` (an `edited` event for an existing posting, folded into the same event if one was already written this run). A failed question fetch keeps the old question set and counts `questionFailures`; it never fails the board.

Raw: all question responses of one board in one run are written as one JSON object `{ "<jobId>": <response> }` to `questions.json.gz`.

### 7.6 Board failures (Q7)

Any `BoardFetchError` (after retries), or more than half of a non-empty response's jobs being invalid, fails the board:

- `last_fetched_at = now`, `consecutive_failures += 1`, `last_error` = short message (kind, status, first 200 characters).
- No posting is changed and nothing is closed.
- When `consecutive_failures` reaches **7**, set `enabled = false` and report it as newly disabled.

A 200 response with zero jobs is a success (its postings close after the second such fetch).

### 7.7 IT filter and text

- `itTrack` is a line-for-line port of `prototypes/it-filter.js`. Track names already match `ItTrack`. Jobs with a null result are counted (`nonIt`) and not stored. Core and adjacent tracks are both stored (Spec 00 D21).
- Staffing boards are stored like any other; `companies.is_staffing` marks them for Spec 05.
- `htmlToText`: decode HTML entities first (Greenhouse double-escapes: `&lt;p&gt;`), then turn `<br>`, `</p>`, `</div>`, `</li>`, headings and `</tr>` into line breaks, prefix `<li>` with "- ", drop `<script>`/`<style>` with their content, strip every other tag, decode entities again, collapse runs of spaces, trim each line, and allow at most one blank line in a row. Links keep their text only. No dependency.
- Descriptions per ATS: Greenhouse `content`; Lever `description` + each `lists[]` as a heading and bullets + `additional`; Ashby `descriptionHtml` (or `descriptionPlain` when there is no HTML); Workable `description`. Empty text is stored as null.

### 7.8 Seed (Q1)

`seedCompanies` validates every entry with `SeedEntry`, then for each `(ats, lower(slug))`: insert if new (`enabled = true`), otherwise update `name`, `is_staffing` and the slug's spelling when they differ. It never deletes a company and never changes `enabled`. A duplicate `(ats, slug)` inside the file fails the command before any write.

### 7.9 Retention

`runRetention` sets `description_text = null` on postings whose `closed_at` is more than 90 days ago and whose description is not already null (Spec 00 §7.2). Nothing else is deleted. R2 expiry is the bucket's lifecycle rule.

### 7.10 Run stats and summary

`crawl` returns these `job_runs.stats` (all numbers):

`boardsTotal, boardsOk, boardsFailed, boardsSkipped, boardsDisabledNow, jobsSeen, nonIt, invalidJobs, opened, edited, closed, reopened, questionsFetched, questionFailures, snapshotsWritten, snapshotFailures, durationMs`.

The Actions summary adds a table of these, the failed boards (up to 50: `ats:slug`, error) and the boards disabled in this run. `seed` returns `inserted, updated, total`; `retention` returns `descriptionsCleared`.

## 8. Edge cases and failure modes

| Case | Behaviour |
|---|---|
| ATS outage for a day | Boards fail, nothing closes; they retry tomorrow. After 7 failed days a board disables itself and is listed in the summary |
| A board is moved to another ATS | Old board 404s for 7 days and disables itself; Osama adds the new board to the seed file |
| A board returns 200 with an empty list by mistake | Postings close only after the second empty successful fetch, the next day |
| A posting disappears once (paging glitch) | First miss does nothing (Q6) |
| Same job listed twice in one response | Keep the first, count the second as invalid |
| Job with a non-http(s) or missing URL | Dropped, counted in `invalidJobs` |
| ATS format change | Zod schema failure → board failure with kind `schema`; the weekly contract check catches it across the board |
| Title changes within IT | Edit; `it_track` updated; `url_slug` unchanged |
| Title changes out of IT | Posting closed with reason `retitled_out_of_it` |
| Greenhouse question fetch fails | Old question set kept; counted |
| R2 unavailable | Crawl continues; `snapshotFailures` counted |
| Two runs overlap | Prevented by the workflow's concurrency group |
| `short_id` collision | Retry with a new id, up to 5 times, then fail that posting (counted invalid) |
| Daily run fails for more than 20 % of boards | Run marked failed (red workflow, GitHub email), stats still stored |
| Scheduled workflows paused by GitHub after 60 days without commits | Handled by Spec 00: `/api/health` `lastCrawlAt`, Spec 05 stale notice |

## 9. Non-functional requirements

- A full run of ~578 boards finishes in under 60 minutes on a GitHub-hosted runner.
- At most one read of each board's job list per day, plus at most one question read per Greenhouse posting per day.
- No new runtime dependency beyond what Spec 00 already has (Zod, Drizzle). HTML conversion, rate limiting and retries are written in the package.
- `packages/sources` imports no Node-only module outside `seed.ts`, `contract-check.ts` and tests, so Spec 06 can call `crawlBoard` from a Worker.
- Logs never include full descriptions or response bodies; errors are truncated to 200 characters.

## 10. Acceptance criteria

- [ ] Migration `<timestamp>_ingestion` adds the four columns, is newer than every migration on `main`, and `pnpm check:migrations` passes.
- [ ] `seed` loads all 578 entries on an empty database and reports `inserted: 578`; a second run reports `inserted: 0, updated: 0`.
- [ ] Each connector parses its recorded fixture into `SourceJob`s with the expected title, URLs, location, remote, department, employment type and non-empty plain-text description (no HTML tags, no `&lt;`).
- [ ] Greenhouse questions for Pulumi job 7984527003 produce exactly 4 stored questions (LinkedIn, GitHub, US state of residence with 51 options, visa sponsorship Yes/No); standard fields and location questions are not stored.
- [ ] Against Postgres, a scripted sequence of fixture runs produces: `opened` on the first run; `edited` with the right `changed` fields after a description change; nothing after one missing run; `closed` after the second; `reopened` when it returns.
- [ ] A board that fails 7 runs in a row is disabled; a failed run changes no posting.
- [ ] Non-IT titles are never stored; the TS `itTrack` matches the prototype on all 3,000 titles in the parity set.
- [ ] Raw `jobs.json.gz` (and `questions.json.gz` for Greenhouse) are written with the Spec 00 key format and gunzip back to the original body.
- [ ] `retention` clears descriptions of postings closed more than 90 days ago and nothing else.
- [ ] `crawl` records the 7.10 stats in `job_runs`; more than 20 % failed boards makes the run `failed` with stats stored.
- [ ] `crawl.yml` and `contract-check.yml` pass `actionlint`-style review: correct secrets, schedule, concurrency and timeouts.
- [ ] CI is green: Biome, types, all tests (database tests with `TEST_DATABASE_URL`), licence check, secret scan.

## 11. Test plan

### 11.1 Fixtures (`packages/sources/test/fixtures/`)

Recorded real responses, no live network in CI:

| File | What |
|---|---|
| `greenhouse-board-pulumicorporation.json` | 4 jobs: engineering (core IT, remote via office), solutions architect (adjacent), sales and marketing (excluded) |
| `greenhouse-board-beamup.json` | 3 sales jobs, all excluded |
| `greenhouse-job-7984527003-questions.json` | Engineering job with residence (US states) and visa-sponsorship questions |
| `greenhouse-job-8037733003-questions.json` | Sales job with a Greater London residence question |
| `lever-board-arvor-insurance.json` | Lever list format with `lists`, `workplaceType`, `categories` |
| `ashby-board-alterion.json` | Ashby with `isRemote`, `workplaceType`, compensation |
| `workable-board-awesomemotive.json` | Workable widget format with `telecommuting`, `locations` |
| `it-filter-parity.json` | 3,000 unique real titles from the November crawl with the prototype's track for each |

Descriptions in the Pulumi fixtures are trimmed (marked "[trimmed for fixture]"); everything else is as served.

### 11.2 Tests

- Unit: `htmlToText` (escaped HTML, lists, scripts, entities, blank lines), `normalizeEmploymentType`, `remoteFromText`, hashes (stable across key order; options change the question hash), `itTrack` parity, each connector against its fixture, Greenhouse question filtering and type mapping, HTTP client (per-host limits with a fake clock, retries on 429/503 with `Retry-After`, no retry on 404, timeout, User-Agent).
- Database (with `TEST_DATABASE_URL`): seed idempotence and duplicate rejection; the open → edit → first miss → close → reopen sequence through `crawlBoard` with a fixture-backed `fetchImpl` and a fake clock; questions upsert and dedupe across postings; board failure counting and auto-disable; retitle out of IT; retention; `crawlAll` stats and the 20 % rule.
- Jobs: `JobFailure` stores stats and marks the run failed.

### 11.3 Weekly contract check (Q18)

`.github/workflows/contract-check.yml`, cron `41 3 * * 1` (Mondays 03:41 UTC) plus manual dispatch. Runs `pnpm --filter @qualifly/sources contract-check`, which fetches one known board per ATS (`greenhouse:pulumicorporation` plus one of its jobs with `questions=true`, `lever:metabase`, `ashby:zapier`, `workable:awesomemotive`) through the real connectors and fails if any schema check fails. No database, no R2, no secrets other than `CRAWLER_CONTACT`. An empty board passes as long as the envelope matches.

## 12. Decisions made in the grilling session

| # | Decision |
|---|---|
| Q1 | One seed file in the repo, upserted on every run, never deletes; no SmartRecruiters |
| Q2 | Store every IT role (on-site and hybrid too); the board defaults to remote |
| Q3 | Greenhouse, Lever (incl. EU), Ashby, Workable only |
| Q4 | One daily run plus manual triggers; `ARCHITECTURE.md` updated. Amended by D38: 09:17 UTC, and at most one crawl per UTC day |
| Q5 | Greenhouse questions for new or changed postings daily, every open posting weekly |
| Q6 | Close after 2 successful fetches in a row without the posting; failures never count; reopen if it returns |
| Q7 | Auto-disable a board after 7 failed days, report it, never close postings because of failures |
| Q8 | 6 boards at once, 4 per host, 250 ms gap, backoff with `Retry-After`, 3 retries, 20 s timeout, `QualiflyBot/1.0` User-Agent. Workable tightened to 1 at a time, 1 s apart (evidence: November 429s) |
| Q9 | `department` and `employment_type` columns on `postings` (amends Spec 00) |
| Q10 | Remote from structured fields, then plain text, else null; eligibility is Spec 02 |
| Q11 | Port Osama's `ats.js` parsers to TypeScript, one connector per ATS, every response checked by Zod |
| Q12 | One `jobs` file per board per day and one `questions` file per Greenhouse board per day in R2 |
| Q13 | Spec 01 writes opened/edited/closed/reopened; Spec 04 detects reposts |
| Q14 | Plain-text descriptions with line breaks; HTML only in R2 |
| Q15 | Content hash over the fields that matter; an edit records which changed and re-queues normalization |
| Q16 | Store Greenhouse custom questions with options and field type, options in the hash; skip standard fields, EEOC and (after checking real responses) location questions |
| Q17 | Title-only IT filter port with a real-title test set; close on retitle out of IT; label staffing boards |
| Q18 | Fixtures in CI; weekly live contract check against one board per ATS |
| R2 defaults | Lever EU fallback on 404; run fails when > 20 % of boards fail (`JobFailure`); retention runs after crawl in the same workflow; `url_slug` stays stable on edits; questions raw file per board per day |

## 13. Implementation notes (18 Dec 2026)

Choices made while building, for review. None changes a decision in §12.

1. **Workable lists a job once per location.** The recorded Awesome Motive board has three rows with the same shortcode (US, India, Brazil). Treating rows 2 and 3 as duplicates (§8) would make 2 of 3 jobs invalid and fail the board (§7.6). Rows with the same shortcode are merged into one job, with their locations joined (§5.2 location rule). Duplicate ids on the other ATS are still counted as invalid.
2. **Seed counts.** §6.3 first said Greenhouse 238; the file has 239 (total 578), and §6.3 is corrected. The data was kept as delivered (reformatted by Biome only).
3. **Questions are fetched before the board's transaction**, so the posting sync and question sync are one transaction (§7.3) without holding it open during HTTP calls. Which postings get questions is decided from a read before the fetch; the transaction then re-reads with the company row locked (`FOR UPDATE`). Effect: a new posting's questions are stored with it (one `opened` event); a question-set change on an existing posting is part of its single `edited`/`reopened` event (`changed` includes `questions`), which is the "folded into the same event" rule.
4. **Event details.** `closed` after two misses has `{ reason: "not_listed" }` (the spec fixes only `retitled_out_of_it`); `opened` has no details; `reopened` has `{ changed }` only when fields changed.
5. **Links kept current.** When only `apply_url`/`job_url` change (not part of the hash), they are updated with `last_seen_at`, without an event. Unchanged postings get only `last_seen_at` (not `updated_at`).
6. **Lever with several pages:** `rawBody` (and `jobs.json.gz`) is a JSON array of the page bodies, each as received. At most 100 pages are read.
7. **Interfaces extended (additions only):** `BoardOutcome.counts` has `snapshotsWritten` and `snapshotFailures` (needed for §7.10); `HttpClientOptions` has `now` and `random` for the fake clock and jitter; `hostPolicies` is merged over the defaults, with `"*"` as the default policy. `JobContext.addSummary(markdown)` lets `crawl` add the failed-boards and disabled-boards sections to the Actions summary; `job_runs.stats` stay the numbers of §7.10.
8. **One board can't stop the run.** `crawlBoard` still throws on database errors (§5.6), but `crawlAll` records such a board as failed (`database: …`) and carries on, so the 20 % rule decides. An unexpected non-`BoardFetchError` while fetching or parsing (a bug) is recorded as a board failure (`error: …`).
9. **`--board`** crawls the named board even if it is disabled (manual diagnosis) but never re-enables it; an unknown board fails the run with `NOT_FOUND`. It still respects `sources.<ats>.enabled`.
10. **Invalid jobs count as not listed**, so a stored posting whose URL turns invalid closes after two such fetches.
11. **Seed file import** is a static JSON import (`with { type: "json" }`), so `seed.ts` has no Node-only import either; a test enforces §9 for every file except `contract-check.ts`.
12. **Database tests** create their own throwaway database per test file (and drop it), so seed counts and `crawlAll` over "all enabled boards" are exact. `@qualifly/db` now also exports `@qualifly/db/migrate` for this. `TEST_DATABASE_URL` must be allowed to create databases (true for CI's container).
13. **Workflow.** Inputs reach the shell through environment variables (no script injection). Retention's condition is `always() && !inputs.board && steps.seed.outcome == 'success'`. No GitHub `environment:` is used because the secrets are repository secrets (`docs/SETUP.md` §6).
14. **IT filter parity** is exact on all 3,000 titles, including the prototype's gaps: Alterion's "Forward Deployment Engineer" matches no track (the prototype only knows "forward deployed"), so it is not stored. Changing that is a filter change for a later spec, with the parity set updated.
15. **Greenhouse details.** The remote flag falls back to text when a "Location Type" metadata value says neither remote, hybrid nor on-site; the text check also reads each office's `location` field. A custom question with an empty label is skipped, and a question that appears twice on one form is linked once.
16. **Not verified live.** The shell that built this cannot reach the job-board APIs; all behaviour is tested against the recorded fixtures. The weekly contract check (§11.3) is the first live run, and the first daily crawl the first full one.

### Independent review fixes (18 Dec 2026)

- A posting reopened after retention gets its fields back (including the description) and is re-queued for normalization; its `reopened` event lists changed fields only when the content really changed.
- `last_success_at` never moves backwards (`greatest(...)`), so an older, slower crawl of the same board can't delay closes (relevant once Spec 06 crawls on demand).
- Merged Workable rows have their locations de-duplicated and sorted, so the API's row order can't change `location` or the content hash.
- A 429 pauses the host for all boards (5.3).
- Board slugs are stored as the ATS spells them and matched case-insensitively (6.3).
- The contract check fails when more than half of a board's jobs are invalid or no description parses, so a renamed field is caught.
- Database errors are recorded with their cause, not Drizzle's "Failed query" prefix.
- `crawl.yml` gives secrets only to the seed, crawl and retention steps.

## Changelog

| Date | Change |
|---|---|
| 18 Dec 2026 | Approved after Round 1 (Q1–Q18); built in Wave 1 ahead of Specs 02 and 03 (D32) |
| 18 Dec 2026 | Built. Implementation notes in §13 |
| 19 Dec 2026 | After the first production crawl: six moved boards replaced in the seed list; `htmlToText` decodes entities until stable (text escaped more than twice) |
| 20 Dec 2026 | Amended (D38): schedule moved to 09:17 UTC; once-a-day guard (`--force` to override); health ignores skipped crawls |
| 22 Dec 2026 | Amended: content hash counts form questions only, and a hash change with no changed field is not an edit (D48); backup schedule at 15:47 UTC (D49) |
