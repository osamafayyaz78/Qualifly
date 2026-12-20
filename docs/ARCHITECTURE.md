# Architecture

Job data flows in from public APIs, gets snapshotted daily, filtered to IT roles, normalized by an LLM into knockout types, and stored in a knockout index. A deterministic rule engine compares that index with each user's Answer Profile. Forwarded emails flow separately into Black Box, which also reads posting status from the crawler.

```mermaid
flowchart TB
    subgraph Ingest["Ingest (daily)"]
        S[Daily run 09:17 UTC<br/>one read per board] --> W1[Greenhouse worker]
        S --> W2[Lever worker]
        S --> W3[Ashby worker]
        S --> W4[Workable worker]
        W1 & W2 & W3 & W4 --> RAW[(Raw snapshots<br/>object storage)]
        RAW --> DIFF[Change detection<br/>hash per posting]
        DIFF --> EV[Posting events<br/>opened · edited · reposted · closed]
        DIFF --> IT[IT-only filter]
        IT --> NORM[LLM normalization<br/>strict JSON schema]
        NORM --> CACHE[(Question cache<br/>by text hash)]
        NORM --> REV[Review queue<br/>low confidence → unknown]
    end

    subgraph Core["Core"]
        IDX[(Knockout index<br/>postings · questions · conditions)]
        RULES{Rule engine<br/>plain code}
        PROF[(Answer Profiles<br/>encrypted)]
    end

    subgraph Product["Product"]
        WEB[Web app<br/>job board · checks · search]
        BB[Black Box Lite]
        PRIV[Privacy center]
    end

    NORM --> IDX
    EV --> IDX
    IDX --> RULES
    PROF --> RULES
    RULES --> WEB
    MAIL[Inbound email webhook] --> BB
    EV --> BB
    BB --> WEB
    PROF --> PRIV
```

## Components

| Component | Responsibility |
|---|---|
| **Scheduler** | One daily GitHub Actions run at 09:17 UTC reads every enabled board once (Spec 01), with per-host rate limits; a crawl skips itself if one already succeeded that UTC day |
| **Source workers** | One connector per ATS, each isolated with exponential backoff, so one failing source doesn't stop the others |
| **Change detection** | Hashes each normalized posting; differences become events that feed Radar and Black Box |
| **IT-only filter** | Drops non-IT roles by title before any LLM call ([DATA_SOURCES.md](DATA_SOURCES.md#it-only-scope)) |
| **LLM normalization** | Classifies each question or requirement into a knockout type and extracts its condition ("authorized in: US", "minimum years: 5") |
| **Question cache** | Keyed by a hash of the normalized question text; many companies reuse the same wording |
| **Rule engine** | Compares conditions with the Answer Profile and returns Pass, Likely knockout or Unknown. No model call |
| **Black Box Lite** | Parses forwarded emails and classifies the likely rejection mechanism from timing and posting status |
| **Web app** | Public job board, Answer Profile, Knockout Check, search, privacy center |

## Data model

The authoritative schema is in [Spec 00, section 6](specs/00-foundation.md#6-data). The table below is the original sketch.


| Table | Key fields |
|---|---|
| `companies` | id, name, ats, slug, is_staffing, last_fetch, last_error |
| `postings` | id, company_id, external_id, title, it_track, location, remote_regions, apply_url, first_seen, last_changed, closed_at, content_hash |
| `posting_events` | posting_id, type (opened, edited, reposted, closed), at |
| `questions` | id, text_hash, text, source (form or description), knockout_type, condition (JSON), confidence |
| `posting_questions` | posting_id, question_id, required |
| `users` | id, email, created_at |
| `answer_profiles` | user_id, encrypted_payload, updated_at |
| `checks` | user_id, posting_id, verdicts (JSON), created_at |
| `inbound_emails` | id, user_id, sender, company, role, received_at, parsed (JSON); raw text deleted after a short retention period |
| `rejections` | id, user_id, posting_id, applied_at, rejected_at, mechanism, evidence (JSON) |

## AI approach

The LLM turns messy text into a fixed structure; plain code makes every decision. That keeps verdicts explainable, testable and cheap.

| Task | Method |
|---|---|
| Classify an application question and extract its condition | LLM with a strict JSON schema, cached by question hash |
| Extract requirements from Lever, Ashby and Workable posting text | LLM extraction of requirement sentences, labeled "from the job description" |
| Compare a requirement with the Answer Profile | Deterministic rules in code |
| Parse forwarded emails | Template rules for common senders first, LLM fallback for unknown formats |
| Classify a rejection's likely mechanism | Rules on time-to-rejection, time of day and posting status |

**Evaluation**

- A labeled set of at least 300 real application questions across all 13 knockout types before launch, growing to 1,000 by Release 2.
- The set runs in CI on every prompt or model change. The merge is blocked if overall accuracy drops below 90% or any knockout type falls below 80%.
- "Unknown" rates are tracked separately: an honest "unknown" is better than a wrong verdict.
- Every user-reported error is added to the set.

**Cost control:** cache by question hash, batch new questions nightly, use a small model for classification and a larger one only for low-confidence cases.

**Privacy:** LLM calls receive only the text needed, with names and email addresses stripped, through providers that don't train on API data.

## Hosting

The MVP runs on **Cloudflare's free tier** at `app.qualifly.workers.dev`. Full detail: [Spec 00](specs/00-foundation.md).

| Need | Plan |
|---|---|
| Web app, API and public job pages | Cloudflare Workers with static assets, server-rendered so search engines can index job pages |
| Crawler, LLM normalization, Radar and retention jobs | Scheduled GitHub Actions (free for the public repo, no CPU limit) |
| Database | Neon Postgres (free plan), AWS US East |
| Raw snapshots | Cloudflare R2, deleted after 30 days |
| Inbound email for Black Box | Needs a domain we own; paste-the-text fallback until then |
| Custom domain | Later, once email forwarding and branded Google sign-in need one |

Cloudflare Pages was considered and dropped: Astro's Cloudflare adapter (v13) and Next.js tooling now target Workers. Vercel's free Hobby plan is non-commercial and GitHub Pages doesn't allow SaaS.

## Stack

Decided in [Spec 00](specs/00-foundation.md):

- **Language:** strict TypeScript across web, API and jobs; Node 24 LTS for jobs.
- **Web:** Astro with React islands; Hono for `/api/*` with Zod validation.
- **Database access:** Drizzle ORM with drizzle-kit migrations; Neon serverless driver on Workers, `postgres.js` in jobs.
- **Shared contracts:** Zod schemas in `packages/core`.
- **LLM:** Anthropic behind an `LlmClient` adapter with a hard monthly budget guard.
- **Monorepo:** pnpm workspaces. **Lint/format:** Biome.
- **Testing:** Vitest (unit tests, contract tests on recorded API responses, the LLM evaluation set), Playwright (end to end).

## Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | A check returns in under 3 s for indexed postings and under 10 s for new ones; snapshots are at most 24 h old |
| Reliability | 99.5% availability during beta, with health checks and alerts per source |
| Security | Personal data encrypted at rest and in transit, least-privilege access, audit logs on personal-data access, secrets in a managed store, never in the repo |
| Observability | Structured logs and metrics, plus a daily LLM cost dashboard |
