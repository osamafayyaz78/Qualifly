# Spec 00: Foundation

| | |
|---|---|
| **Status** | Approved (amended 19 Dec 2026 by Spec 02) |
| **Wave** | 0, built alone before any other spec |
| **Owner packages** | `packages/core`, `packages/db`, `packages/platform`, repo root config, CI/CD, skeletons of `apps/web` and `apps/jobs` |
| **Depends on** | Nothing |
| **Consumed by** | Every other spec |

## 1. Purpose and scope

Spec 00 builds the skeleton every other spec plugs into: the monorepo, shared types and contracts, the full initial database schema, the platform adapters (logging, settings, environment, encryption, file storage, LLM with budget guard), CI/CD, and a deployed "hello world" of the website and jobs runner.

When Spec 00 is merged, a sub-agent working on any later spec can import shared types, read and write the database, call the LLM within budget, store raw files, log, and ship through CI, without inventing any of that infrastructure.

## 2. Out of scope

- Any job-board connector or crawling (Spec 01).
- LLM prompts, question classification, eval set (Spec 02).
- Answer Profile logic and the rule engine (Spec 03). Spec 00 only defines the types and the posting-summary rule.
- Product pages beyond a placeholder home page (Specs 05–07).
- Sign-in library and its tables (Spec 09). Spec 00 creates only a minimal `users` table.
- Black Box parsing (Spec 08).

## 3. Depends on

Nothing. External services, set up by Osama using `docs/SETUP.md`:

| Service | Used for |
|---|---|
| Cloudflare (free plan) | Workers hosting at `app.qualifly.workers.dev`, R2 bucket |
| Neon (free plan), AWS US East (N. Virginia) | Postgres 18, project `qualifly`: branches `production` (default) and `dev` (local development) |
| Anthropic API | `LlmClient` provider |
| GitHub Actions | CI, deploys, scheduled jobs |

## 4. Owns

```
qualifly/
├── package.json                 # root scripts, packageManager pin
├── pnpm-workspace.yaml          # apps/*, packages/*
├── tsconfig.base.json           # strict settings shared by all packages
├── biome.json                   # lint + format rules
├── .nvmrc                       # 24
├── .env.example                 # every variable, no values
├── .github/
│   ├── workflows/ci.yml         # every push and PR
│   ├── workflows/deploy.yml     # merge to main → migrate → deploy
│   └── dependabot.yml           # weekly, grouped
├── docs/SETUP.md                # (written with this spec)
├── packages/
│   ├── core/                    # Zod schemas and pure functions
│   ├── db/                      # Drizzle schema, migrations, connections
│   └── platform/                # adapters: logger, settings, env, crypto, blob store, LLM
└── apps/
    ├── web/                     # Astro + React + Hono skeleton, /api/health
    └── jobs/                    # CLI runner skeleton for GitHub Actions
```

Later specs add code inside their own packages and inside `apps/web/src/features/<spec>/` and `apps/jobs/src/commands/<spec>/`. They do not edit Spec 00 files, except to register their routes or commands at the single documented registration point (see 5.8 and 5.9), and to add migrations (see 6.3).

## 5. Interfaces

All shared shapes are **Zod schemas in `packages/core`**. TypeScript types are derived with `z.infer`. Nothing outside `core` redefines these shapes.

### 5.1 Enums (`@qualifly/core`)

```ts
export const ATS = z.enum(["greenhouse", "lever", "ashby", "workable"]);

export const KNOCKOUT_TAXONOMY_VERSION = "v1" as const;
export const KnockoutType = z.enum([
  "work_authorization",   // 1
  "sponsorship",          // 2
  "location",             // 3 current location or residency
  "timezone",             // 4 timezone or working-hours overlap
  "onsite",               // 5 onsite, hybrid or relocation
  "min_experience",       // 6
  "degree",               // 7
  "certification",        // 8
  "clearance",            // 9
  "salary",               // 10 informational only, never a knockout
  "start_date",           // 11 start date or notice period
  "language",             // 12
  "other_required",       // 13 other required yes/no
]);

export const ItTrack = z.enum([
  // core (shown by default)
  "eng_leadership", "security", "devops_sre", "qa_test", "ml_ai", "data_engineering",
  "mobile", "frontend", "fullstack", "backend", "product_design", "product_management",
  "software_general",
  // adjacent (hidden behind a toggle)
  "solutions_engineering", "technical_support", "it_ops", "tpm_delivery", "analytics", "devrel",
]);
export const CORE_IT_TRACKS: ReadonlySet<ItTrack>; // the first 13

export const VerdictResult = z.enum(["pass", "likely_knockout", "unknown"]);
export const ConditionSource = z.enum(["form", "description"]);
```

### 5.2 Conditions, one per knockout type

Every condition shares a base:

```ts
const ConditionBase = z.object({
  source: ConditionSource,            // application form question or job description
  sourceText: z.string().min(1),      // exact words, shown to the user
  confidence: z.number().min(0).max(1),
});
```

Codes: countries are ISO 3166-1 alpha-2 (`US`, `PK`); languages are ISO 639-1 (`en`, `de`); levels are CEFR (`A1`–`C2`); regions are from the fixed `Region` enum below.

```ts
export const Region = z.enum(["EU", "EEA", "UK", "NA", "LATAM", "APAC", "EMEA", "MENA", "WORLDWIDE"]);

export const Condition = z.discriminatedUnion("type", [
  ConditionBase.extend({ type: z.literal("work_authorization"),
    countries: z.array(CountryCode).min(1), mode: z.enum(["any", "all"]) }),
  ConditionBase.extend({ type: z.literal("sponsorship"),
    sponsorshipAvailable: z.boolean().nullable() }),            // null = not stated
  ConditionBase.extend({ type: z.literal("location"),
    allowedCountries: z.array(CountryCode), allowedRegions: z.array(Region),
    excludedCountries: z.array(CountryCode) }),
  ConditionBase.extend({ type: z.literal("timezone"),
    timezones: z.array(z.string()),                              // IANA names, e.g. "America/New_York"
    utcWindow: z.object({ startMinute: z.number().int().min(0).max(1439),
                          endMinute: z.number().int().min(0).max(1439) }).nullable(),
    minOverlapHours: z.number().min(0).max(24).nullable() }),
  ConditionBase.extend({ type: z.literal("onsite"),
    mode: z.enum(["onsite", "hybrid", "relocate"]), locations: z.array(z.string()) }),
  ConditionBase.extend({ type: z.literal("min_experience"),
    years: z.number().min(0).max(40), skill: z.string().nullable() }), // null = overall
  ConditionBase.extend({ type: z.literal("degree"),
    minLevel: z.enum(["bachelor", "master", "phd"]), field: z.string().nullable(),
    equivalentAccepted: z.boolean() }),
  ConditionBase.extend({ type: z.literal("certification"),
    names: z.array(z.string()).min(1), mode: z.enum(["any", "all"]) }),
  ConditionBase.extend({ type: z.literal("clearance"),
    level: z.string(), country: CountryCode }),
  ConditionBase.extend({ type: z.literal("salary"),
    range: z.object({ min: z.number().nullable(), max: z.number().nullable(),
                      currency: z.string().length(3), period: z.enum(["year", "month", "hour"]) }).nullable() }),
  ConditionBase.extend({ type: z.literal("start_date"),
    maxNoticeDays: z.number().int().min(0) }),
  ConditionBase.extend({ type: z.literal("language"),
    language: LanguageCode, minLevel: CefrLevel.nullable() }),
  ConditionBase.extend({ type: z.literal("other_required"),
    questionText: z.string(), requiredAnswer: z.enum(["yes", "no"]) }),
]);
```

Rules every consumer must respect:

- A condition with `confidence` below the `llm.confidence_threshold` setting is treated as **Unknown** by the rule engine.
- `salary` conditions always produce **Unknown**. They are shown for information and never produce a knockout.

### 5.3 Verdicts and the posting summary

```ts
export const QuestionVerdict = z.object({
  questionId: z.string().uuid(),
  knockoutType: KnockoutType.nullable(),     // null = question is not a knockout type
  result: VerdictResult,
  reason: z.string(),                        // short code, e.g. "AUTH_COUNTRY_MISSING", "LOW_CONFIDENCE"
  source: ConditionSource,
  sourceText: z.string(),
});

export const PostingSummary = z.object({
  result: VerdictResult,
  counts: z.object({ pass: z.number().int(), likelyKnockout: z.number().int(), unknown: z.number().int() }),
});

export function summarizePosting(verdicts: QuestionVerdict[]): PostingSummary;
```

`summarizePosting` rule:

1. If any verdict is `likely_knockout` → `likely_knockout`.
2. Else if there is at least one verdict and every verdict is `pass` → `pass`.
3. Else → `unknown`, including when there are **zero** verdicts.

Counts are always returned and always shown next to the result.

### 5.4 Posting (shared read model)

```ts
export const Posting = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  companyName: z.string(),
  ats: ATS,
  boardSlug: z.string(),
  externalJobId: z.string(),
  title: z.string(),
  itTrack: ItTrack,
  location: z.string().nullable(),           // as written by the employer
  remote: z.boolean().nullable(),
  applyUrl: z.string().url(),
  jobUrl: z.string().url(),
  shortId: z.string(),                       // 8 chars, used in public URLs
  urlSlug: z.string(),                       // "{company-slug}/{title-slug}-{shortId}"
  firstSeenAt: z.coerce.date(),
  lastChangedAt: z.coerce.date(),
  closedAt: z.coerce.date().nullable(),
});
```

### 5.5 Errors (`@qualifly/core`)

```ts
export const ErrorCode = z.enum([
  "VALIDATION_FAILED", "NOT_FOUND", "POSTING_NOT_FOUND", "UNSUPPORTED_ATS", "UNAUTHENTICATED",
  "FORBIDDEN", "RATE_LIMITED", "LLM_BUDGET_EXHAUSTED", "LLM_PAUSED", "LLM_FAILED",
  "UPSTREAM_FAILED", "CONFIG_INVALID", "INTERNAL",
]);

export class AppError extends Error {
  constructor(public code: ErrorCode, message: string, public httpStatus = 400, public details?: unknown);
}

// Every API error response body:
export const ApiErrorBody = z.object({
  error: z.object({ code: ErrorCode, message: z.string(), requestId: z.string() }),
});
```

Later specs may add codes to `ErrorCode` (append only). Unexpected errors map to `INTERNAL`, HTTP 500, with no internal details in the body.

### 5.6 Platform adapters (`@qualifly/platform`)

Each adapter is an interface plus implementations for Workers and Node, and a fake for tests.

```ts
// Logger: one JSON line per event
export interface Logger {
  debug(msg: string, ctx?: Record<string, unknown>): void;
  info(msg: string, ctx?: Record<string, unknown>): void;
  warn(msg: string, ctx?: Record<string, unknown>): void;
  error(msg: string, ctx?: Record<string, unknown>): void;
  child(ctx: Record<string, unknown>): Logger;   // e.g. { job: "crawl", company: "kong" }
}

// Settings: runtime switches from the `settings` table
export interface Settings {
  get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;
}
// Workers cache values for 60 s; jobs read once at start.

// Env: validated at startup; throws AppError("CONFIG_INVALID") listing every bad variable
export function loadEnv<S extends z.ZodTypeAny>(schema: S, source: Record<string, unknown>): z.infer<S>;

// Crypto: AES-256-GCM via Web Crypto (works on Workers and Node)
export interface Crypto {
  encrypt(plaintext: string): Promise<string>;   // "v{keyVersion}." + base64url(iv[12] || ciphertext || tag)
  decrypt(token: string): Promise<string>;       // picks the key by version; throws on tampering
}

// BlobStore: R2 (binding on Workers, S3 API in jobs)
export interface BlobStore {
  put(key: string, body: Uint8Array | string, opts?: { contentType?: string; gzip?: boolean }): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;   // transparently gunzips
  delete(key: string): Promise<void>;
}

// LlmClient: the only way any code calls an LLM
export interface LlmClient {
  completeJson<S extends z.ZodTypeAny>(req: {
    purpose: string;                              // e.g. "classify_question", recorded in llm_usage
    model: "small" | "large";                     // mapped to concrete model ids in config
    system: string;
    prompt: string;
    schema: S;                                    // response validated with Zod
    maxOutputTokens: number;
  }): Promise<z.infer<S>>;
}
```

**LlmClient budget guard** (in the real implementation, not optional):

1. Before each call, read `llm.paused`; if true, throw `AppError("LLM_PAUSED")`.
2. Sum `llm_usage.cost_usd` for the current UTC calendar month. If that sum is at or above `llm.monthly_cap_usd`, throw `AppError("LLM_BUDGET_EXHAUSTED")`.
3. Make the call. Record a row in `llm_usage` (model, purpose, tokens, cost, ok) whether it succeeds or fails.
4. Validate the JSON response with the given schema. Retry once on invalid JSON, then throw `AppError("LLM_FAILED")`.

Cost is computed from a per-model price table in `platform` config (USD per million input and output tokens). `FakeLlmClient` returns scripted responses and records calls, for tests. CI never uses the real client except in the eval workflow (Spec 02).

### 5.7 Database access (`@qualifly/db`)

```ts
export function createWorkerDb(databaseUrl: string): Db;   // Neon serverless driver (HTTP)
export function createNodeDb(databaseUrl: string): Db;     // postgres.js, direct connection
export * as schema from "./schema";                        // Drizzle tables (section 6)
```

Both return the same Drizzle `Db` type, so query code is shared.

### 5.8 Website skeleton (`apps/web`)

- Astro (current major, `output: "server"`) with the `@astrojs/cloudflare` adapter targeting Workers, and the React integration.
- `src/pages/api/[...path].ts` forwards every `/api/*` request to one Hono app built in `src/api/app.ts`.
- **Registration point:** `src/api/routes.ts` mounts each feature's Hono router, one line per spec.
- A request-ID middleware, an error middleware (`AppError` → `ApiErrorBody`), and a logger middleware.
- `GET /api/health` → `200 { status: "ok" | "degraded", db: "ok" | "error", storage: "ok" | "error", version: <git sha>, lastCrawlAt: <timestamp | null> }`. `lastCrawlAt` is the latest finished `crawl` row in `job_runs`; it is `null` until Spec 01 exists.
- `src/pages/index.astro`: a placeholder home page with the product name and tagline.
- `cloudflare.config.ts` (Cloudflare `cf` CLI; Astro's adapter v15 no longer uses Wrangler): Worker name `app` (account subdomain `qualifly`, so the site is `app.qualifly.workers.dev`), R2 binding `RAW_SNAPSHOTS`, secret `DATABASE_URL`, text `APP_VERSION`, `nodejs_compat` flag. Astro's Cloudflare Images and KV sessions are turned off so no extra resources are provisioned.

### 5.9 Jobs skeleton (`apps/jobs`)

- Node 24 CLI: `pnpm --filter @qualifly/jobs start <command> [--flags]`.
- **Registration point:** `src/commands/index.ts` maps command names to handlers, one line per spec.
- Every command run inserts a `job_runs` row at start and updates it at the end with status and stats, and appends a Markdown summary to `$GITHUB_STEP_SUMMARY` when running in Actions.
- Ships one command, `healthcheck`, which checks the database, R2 and environment, then exits 0 or 1.

## 6. Data

### 6.1 Conventions

- Primary keys: UUIDv7, generated in application code.
- Timestamps: `timestamptz`, always UTC, columns end in `_at`.
- Enumerated values are stored as `text` and validated with the Zod enums in `core`. No Postgres enum types, so adding a value never needs a blocking migration.
- `created_at` and `updated_at` on every mutable table.
- Foreign keys always indexed.

### 6.2 Initial schema (migrations `<timestamp>_initial` and `<timestamp>_seed_settings`)

| Table | Columns | Keys and indexes |
|---|---|---|
| `companies` | id, name, ats, board_slug, is_staffing (bool, default false), enabled (bool, default true), last_fetched_at, last_success_at, last_error (text), consecutive_failures (int, default 0), created_at, updated_at | unique (ats, board_slug) |
| `postings` | id, company_id → companies, ats, board_slug, external_job_id, title, it_track, location, remote (bool, nullable), apply_url, job_url, description_text (nullable; cleared 90 days after close), content_hash, short_id, url_slug, first_seen_at, last_seen_at, last_changed_at, closed_at (nullable), reposted_from_id → postings (nullable), normalization_status (`pending` / `done` / `failed` / `budget_paused`), created_at, updated_at | unique (ats, board_slug, external_job_id); unique (short_id); unique (url_slug); index (closed_at), (company_id), (it_track) |
| `posting_events` | id, posting_id → postings, type (`opened` / `edited` / `closed` / `reopened` / `reposted`), occurred_at, details (jsonb) | index (posting_id, occurred_at) |
| `questions` | id, text_hash, text, source (`form` / `description`), knockout_type (nullable = not a knockout), condition (jsonb, validated by `Condition`), confidence (real), status (`pending` / `classified` / `needs_review`), taxonomy_version, prompt_version, model, created_at, classified_at | unique (text_hash, source, taxonomy_version) |
| `posting_questions` | posting_id → postings, question_id → questions, required (bool), position (int) | primary key (posting_id, question_id) |
| `users` | id, email (unique, case-insensitive), created_at, deleted_at (nullable) | unique (lower(email)) |
| `answer_profiles` | user_id → users (primary key), encrypted_payload (text, `Crypto` token), schema_version (int), updated_at | |
| `checks` | id, user_id → users, posting_id → postings, summary (jsonb, `PostingSummary`), verdicts (jsonb, `QuestionVerdict[]`), created_at | index (user_id, created_at) |
| `inbound_emails` | id, user_id → users, received_at, kind (`confirmation` / `rejection` / `other`), sender_domain, parsed (jsonb), raw_blob_key (nullable), raw_deleted_at (nullable), created_at | index (user_id, received_at) |
| `rejections` | id, user_id → users, posting_id → postings (nullable), company_name, role_title, applied_at (nullable), rejected_at, mechanism (`likely_automated` / `likely_batch_close` / `likely_human` / `posting_closed` / `unknown`), evidence (jsonb), created_at | index (user_id, rejected_at) |
| `llm_usage` | id, at, purpose, model, input_tokens, output_tokens, cost_usd (numeric(12,6)), ok (bool), job_run_id → job_runs (nullable) | index (at) |
| `job_runs` | id, kind (`crawl` / `normalize` / `radar` / `retention` / `healthcheck` / …), started_at, finished_at (nullable), status (`running` / `succeeded` / `failed`), stats (jsonb) | index (kind, started_at) |
| `settings` | key (primary key), value (jsonb), updated_at | |

`inbound_emails` and `rejections` are placeholders shaped for Spec 08, which may amend them through its own migration.

**Seed rows for `settings`** (inserted by the `seed_settings` migration; existing values are kept):

| Key | Default |
|---|---|
| `sources.greenhouse.enabled`, `sources.lever.enabled`, `sources.ashby.enabled`, `sources.workable.enabled` | `true` |
| `llm.paused` | `false` |
| `llm.monthly_cap_usd` | `10` |
| `llm.confidence_threshold` | `0.7` |

### 6.3 Migrations after the initial one

- Generated with drizzle-kit and committed. File names start with a UTC timestamp, so migrations from parallel specs never collide.
- **Expand and contract only:** a migration may add tables, columns (nullable or with a default), indexes and constraints. Removing or renaming happens only in a later migration, once no deployed code uses the old shape.
- Spec 09 adds its sign-in tables in its own migration.

### 6.4 Storage (R2)

- Bucket `qualifly-raw`. A lifecycle rule deletes objects after **30 days**.
- Key format: `raw/{ats}/{board_slug}/{YYYY-MM-DD}/{kind}.json.gz`, where `kind` is chosen by the writing spec (for example `jobs` or `job-{id}`).

## 7. Behaviour and rules

1. **Only IT roles are stored.** Spec 01 applies the IT filter before writing. Spec 00 makes this possible by providing `ItTrack` and requiring `postings.it_track` to be non-null.
2. **Retention** (run by Spec 01's retention job, rules fixed here): description text cleared 90 days after `closed_at`; closed posting metadata and `posting_events` kept indefinitely; R2 raw files deleted after 30 days by the bucket's lifecycle rule.
3. **Settings** are the only runtime switches. Changing one is an SQL update; no admin screen.
4. **Secrets** live only where used: GitHub Actions secrets for jobs, Cloudflare Worker secrets for the website, `.env` and `.dev.vars` locally (both git-ignored).
5. **Passwordless only.** No table, column or code stores passwords. If passwords are ever added, they must be hashed with Argon2id at OWASP's minimum or stronger (19 MiB memory, 2 iterations, parallelism 1).
6. **Personal data at rest** is encrypted with `Crypto`. Guest Answer Profiles stay in the visitor's browser and never reach the server.
7. **Imports:** packages import each other only through `@qualifly/<name>` (their public `index.ts`), never internal paths. Enforced by a Biome rule or a CI script.

## 8. Edge cases and failure modes

| Case | Required behaviour |
|---|---|
| A required environment variable is missing | App or job refuses to start; error lists every missing or invalid variable |
| Database unreachable | `/api/health` returns 503 `degraded` with `db: "error"`; jobs exit non-zero and record a failed `job_runs` row if possible |
| R2 unreachable | `/api/health` `storage: "error"`; `BlobStore` throws `UPSTREAM_FAILED` |
| LLM cap reached mid-job | `LLM_BUDGET_EXHAUSTED` thrown; callers (Spec 02) leave items `budget_paused` and continue |
| Encrypted value was tampered with | `decrypt` throws; never returns partial plaintext |
| Encrypted value has an unknown key version | `decrypt` throws `CONFIG_INVALID` naming the version |
| Two specs' migrations land in the same week | Timestamp file names keep order; CI applies all migrations to a fresh database on every run |
| Scheduled workflows auto-disabled after 60 days without repo activity | `/api/health` exposes `lastCrawlAt`. Spec 05 shows a "data may be stale" notice when it is over 48 hours old; `docs/SETUP.md` explains how to re-enable workflows |

## 9. Non-functional requirements

| Area | Requirement |
|---|---|
| Cost | $0 hosting on free plans; LLM spend hard-capped at `llm.monthly_cap_usd` |
| Performance | `/api/health` responds in under 500 ms (cold database excluded); website CPU per request stays under the free plan's 10 ms for the placeholder page |
| Security | No secrets in the repo (CI secret scan); personal data encrypted with AES-256-GCM; passwordless sign-in only |
| Licences | Dependencies limited to MIT, Apache-2.0, BSD-2/3-Clause, ISC (CI check) |
| Portability | Cloudflare- and vendor-specific code only inside `platform` and `db` adapters |
| Observability | Every log line is JSON with level, message and context; every job run recorded in `job_runs` with a summary in Actions |

## 10. Acceptance criteria

- [ ] `pnpm install` and `pnpm -r build` succeed from a clean clone on Node 24.
- [ ] CI runs on every push and pull request: Biome check, type-check, unit tests, migrations applied to a throwaway Postgres container, licence check, secret scan.
- [ ] The initial migration creates every table in 6.2 and seeds `settings`, on the CI container and on Neon `dev` and `production`.
- [ ] `packages/core` exports every schema in section 5 and `summarizePosting`, with tests.
- [ ] `packages/platform` provides the logger, settings reader, env loader, crypto, blob store and `LlmClient` (real and fake), with tests, including the budget guard.
- [ ] `packages/db` exposes `createWorkerDb`, `createNodeDb` and the schema.
- [ ] The Worker is deployed at `app.qualifly.workers.dev`, serving the placeholder home page and `GET /api/health`.
- [ ] `pnpm --filter @qualifly/jobs start healthcheck` passes in a GitHub Actions run against production.
- [ ] Merging to `main` applies migrations, then deploys the Worker, automatically.
- [ ] Dependabot is configured for weekly grouped updates.
- [ ] `.env.example` lists every variable used; each package has a README.

## 11. Test plan

| Area | Tests |
|---|---|
| `core` | `summarizePosting`: table-driven cases (any knockout, all pass, mixed with unknown, zero verdicts). Every `Condition` variant parses a valid example and rejects invalid ones. `ItTrack` core/adjacent split |
| `platform` crypto | Round trip; different IV every call; tampered token rejected; unknown key version rejected; decrypt with a previous key version still works |
| `platform` LLM | Budget guard blocks at and above the cap; `llm.paused` blocks; usage row written on success and failure; invalid JSON retried once then `LLM_FAILED` |
| `platform` settings and env | Defaults read correctly; Workers cache honours the 60 s TTL; env loader reports all bad variables at once |
| `db` | Fresh Postgres: migration applies; unique constraints on `companies` and `postings` reject duplicates; settings seeded |
| `apps/web` | Hono `/api/health` with fake db/storage returns `ok` and `degraded`; `AppError` maps to `ApiErrorBody` with the right status; unknown errors give 500 `INTERNAL` without details |
| End to end | Playwright smoke test: built site loads the home page and `/api/health` returns 200 |

No fixed coverage percentage. Each later spec lists the tests it must add.

## 12. Environment variables

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | web, jobs | Neon connection string (`dev` branch locally, `production` in GitHub secrets; the deploy passes it to the Worker) |
| `ANTHROPIC_API_KEY` | jobs (and web if Spec 06 needs on-demand classification) | |
| `LLM_MODEL_SMALL`, `LLM_MODEL_LARGE` | jobs, web | Concrete Anthropic model ids |
| `PROFILE_ENCRYPTION_KEY`, `PROFILE_ENCRYPTION_KEY_VERSION` | web | 32 random bytes, base64; version starts at 1 |
| `PROFILE_ENCRYPTION_KEY_PREVIOUS`, `PROFILE_ENCRYPTION_KEY_PREVIOUS_VERSION` | web | Optional, only during key rotation |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | jobs | S3-compatible access; the Worker uses the `RAW_SNAPSHOTS` binding instead |
| `CRAWLER_CONTACT` | jobs | Contact URL or email sent in the crawler's User-Agent |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | deploy workflow | GitHub secrets only |
| `APP_VERSION` | web | Set by the deploy (short git SHA); reported by `/api/health` |
| `LOG_LEVEL` | jobs | `debug` / `info` / `warn` / `error`, default `info` |
| `TEST_DATABASE_URL` | tests | Throwaway Postgres; database tests are skipped without it |

## 13. Decisions made in the grilling session

| # | Decision |
|---|---|
| 1 | Strict TypeScript everywhere; Node 24 LTS |
| 2 | Website and API on Cloudflare Workers with static assets, `workers.dev` address (Pages dropped: Astro's adapter v13 and Next.js tooling no longer target Pages) |
| 3 | Astro with React islands; Hono for `/api/*` with Zod validation and a typed client |
| 4 | Crawler and LLM jobs on scheduled GitHub Actions (free for the public repo), guarded against the 60-day auto-disable |
| 5 | Neon Postgres, AWS US East; Drizzle + drizzle-kit; Neon serverless driver on Workers, `postgres.js` in jobs |
| 6 | Raw job-board responses compressed in R2, deleted after 30 days |
| 7 | Anthropic behind `LlmClient`; all vendor-specific code behind adapters |
| 8 | Free tier first; Cloudflare Workers Paid ($5/month) only when a measured limit forces it |
| 9 | LLM spend capped at $10/month inside `LlmClient`, recorded in `llm_usage`; spending limit also set in the Anthropic console |
| 10 | Public repo, no licence for now, revisit before the beta |
| 11 | pnpm workspaces, no build orchestrator |
| 12 | Package layout and ownership as in section 4 and the spec index |
| 13 | ES modules, kebab-case files, named exports, `@qualifly/*` imports, README per package, public `index.ts` only |
| 14 | Biome for lint and format |
| 15 | Exact versions, weekly Dependabot, permissive licences only, new dependencies only if a spec lists them |
| 16 | Zod in `packages/core` is the single source of truth |
| 17 | 13 knockout types versioned `v1`; condition shapes as in 5.2; salary never a knockout |
| 18 | Posting summary rule as in 5.3 |
| 19 | UUIDv7 keys, `(ats, board_slug, external_job_id)` identity, readable job URLs, UTC `timestamptz` |
| 20 | Whole initial schema in Spec 00; later changes only through timestamp-ordered migrations; sign-in tables from Spec 09 |
| 21 | Store core and adjacent IT roles only; retention as in section 7 |
| 22 | `settings` table for runtime switches |
| 23 | Passwordless sign-in only; Argon2id at OWASP minimum if passwords are ever added |
| 24 | AES-256-GCM via Web Crypto with key-version marker (quantum-safe for stored data) |
| 25 | Secrets only where used; CI secret scan; env validated with Zod at startup |
| 26 | One `AppError` type and one JSON error shape; jobs isolate failures per company |
| 27 | Structured JSON logs; Workers Logs, Actions summaries and GitHub failure emails; no third-party monitoring |
| 28 | Vitest (unit, contract with recorded responses), Playwright (end to end); fake `LlmClient` in CI |
| 29 | Local (Neon `dev` branch) and production only; throwaway Postgres in CI |
| 30 | CI on every push; LLM eval only on prompt or model changes; migrate then deploy on merge; expand-and-contract migrations |
| 31 | Build in waves (00 → 01/02/03 → 04/05/08/09 → 06/07); one branch and pull request per spec; CI plus an independent review agent; Osama merges |
| 32 | `docs/SETUP.md` covers the accounts only Osama can create |
| 33 | Done = the skeleton in section 10 runs end to end |
| 34 | `main` protected by a GitHub ruleset: pull requests required, no force pushes or deletion; required CI check added once CI exists |
| 35 | No fixed coverage percentage; each spec lists its required tests |
| 36 | Specs themselves also go through pull requests that Osama merges |

## 14. Implementation choices made while writing this spec

These follow from the decisions above but weren't asked as separate questions. Change them in review if needed.

1. Enumerated values stored as `text` validated by Zod, not Postgres enums, to keep migrations expand-only.
2. A posting with zero extracted requirements summarizes as **Unknown**, not Pass.
3. Default `llm.confidence_threshold` is 0.7, adjustable in `settings`.
4. The guard against the 60-day auto-disable is a staleness signal (`lastCrawlAt` in `/api/health`, notice after 48 hours), because the protected `main` branch rules out an automatic keep-alive commit.
5. A `job_runs` table was added, so job summaries, health and staleness have one source.
6. Workers cache `settings` for 60 seconds.

## 15. Implementation notes (17 Dec 2026)

Choices made while building, for review. None changes a decision in §13.

1. **Versions** at build time: Node 24 in CI (local 22.23), pnpm 10.28, TypeScript 7.0, Astro 7.5 with `@astrojs/cloudflare` 15, React 19, Hono 5, Zod 4, Drizzle ORM 0.45, Vitest 5, Biome 2.6, Playwright 1.66. All pinned exactly.
2. **Deploy tool:** `cf deploy --prebuilt --secrets-file` replaces Wrangler (D30). `DATABASE_URL` reaches the Worker from GitHub secrets at every deploy.
3. **Licence check as implemented:** every dependency listed directly in a `package.json` must be MIT, Apache-2.0, BSD-2/3-Clause or ISC, or a public-domain-style licence (Unlicense, CC0-1.0, 0BSD, BlueOak-1.0.0; `postgres` is Unlicense). Indirect dependencies may not be GPL or AGPL. Build tools pull in LGPL (image library) and MPL-2.0 (CSS minifier) indirectly; these are allowed because they are not shipped or modified.
4. **Tests against real Postgres** use `TEST_DATABASE_URL` (Postgres 18 container in CI) and are skipped without it.
5. **End-to-end smoke** in CI accepts a "degraded" health response, because the Neon HTTP driver has no Neon to reach there. The deploy workflow checks for a real 200 against production, then runs the jobs `healthcheck` against Neon and R2.
6. **One required check:** the `ci` job aggregates lint, types, tests, migrations, licences, end-to-end and secret scan, so the `main` ruleset requires just `ci`.
7. **LLM defaults:** small `claude-haiku-5-5`, large `claude-sonnet-5-5`, priced from Anthropic's list prices. A model with no configured price is refused at startup, so the budget can always be enforced.
8. **Drizzle helpers** (`eq`, `sql`, …) are re-exported from `@qualifly/db` to keep a single Drizzle instance across packages.
9. **Web environment for Spec 00** is only `DATABASE_URL` and `APP_VERSION`; the encryption key is added when Spec 03 first uses it.
10. **Migration order (D31).** Drizzle applies only migrations newer than the newest one in the database, so a parallel branch's older migration would be skipped silently. Two guards: CI runs `pnpm check:migrations`, which fails a branch whose new migration is not newer than every migration on `main`, or that edits a merged one; and `pnpm db:migrate` refuses to run if any local migration would be skipped. The `main` ruleset should require branches to be up to date before merging, so two green branches can't both merge against an old `main`.
11. **`lastCrawlAt`** is the latest crawl with status `succeeded`; running, crashed and failed runs are ignored.
12. **Errors with status 500 or above** return a generic message (the code is kept) and the real message is logged, because they can carry provider errors, configuration or spend. 4xx messages are returned as written.
13. **Posting links** (`applyUrl`, `jobUrl`) accept only `http` and `https`, so a `javascript:` link from an ATS can't become stored XSS.
14. **Storage errors**, including network failures, surface as `UPSTREAM_FAILED` (502) from both blob stores.
15. **Settings with the wrong type** fall back to the default and are logged; `llm.paused` falls back to paused (true), never to unpaused.
16. **LLM cap under concurrency:** the guard checks spend before a call and records it after, so parallel calls can each pass and overshoot the cap by at most one call's cost per concurrent call. Spec 02 limits LLM concurrency to keep this small.
17. **`createNodeDb`** returns `{ db, close }` rather than a bare `Db`, so jobs can close the connection pool on exit.
18. **Manual deploys** (`workflow_dispatch`) run only from `main`; the deploy waits until `/api/health` reports the new short-SHA version.

## Changelog

| Date | Change |
|---|---|
| 12 Dec 2026 | Approved |
| 17 Dec 2026 | Worker renamed `app` and account subdomain set to `qualifly`, so the site is `app.qualifly.workers.dev` (keeps the founder's username out of the public URL) |
| 17 Dec 2026 | Neon branches named `production` (Neon's default name) and `dev`; Postgres 18 |
| 17 Dec 2026 | Built. Implementation notes in §15; deploy via `cf` CLI; migrations split into `initial` and `seed_settings` |
| 17 Dec 2026 | Independent review fixes: migration-order guards (D31), health `lastCrawlAt`, generic 5xx messages, http(s)-only links, storage errors, settings fail-safe, deploy hardening (§15 items 10–18) |
| 18 Dec 2026 | Amended by [Spec 01](01-ingestion.md): `postings.department`, `postings.employment_type`, `questions.field_type`, `questions.options`; core enums `EmploymentType`, `QuestionFieldType`; `Posting` gains department and employment type; `JobFailure` in the jobs runner |
| 19 Dec 2026 | Amended by [Spec 02](02-normalization.md): `questions.conditions` (array) replaces `condition`, plus `method`, `attempts`, `last_error`; `postings.language`; `NormalizationStatus` gains `skipped`; `llm_usage` cache token columns; settings `llm.concurrency` and `normalize.max_minutes`; `LocationCondition.allowedSubdivisions`; LLM client prompt caching and cache pricing |
