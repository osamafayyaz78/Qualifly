# Qualifly

**Qualify first. Then apply.**

Qualifly tells job seekers which application question will reject them *before* they apply, and explains their rejections *after* they happen. It reads public job-board data and the user's own answers. It never helps anyone misrepresent themselves.

> **Status:** Building in public. The foundation, daily ingestion of 584 job boards and the LLM normalization (eval gate passed) are live; the Answer Profile comes next. Public beta is targeted for early February 2027.
> What happened day by day: [`docs/BUILD_LOG.md`](docs/BUILD_LOG.md). The plan: [`docs/MVP_PLAN.md`](docs/MVP_PLAN.md).

---

## The problem

Job seekers can't see why they're rejected, so they keep fixing the wrong thing.

- **Rejections are fast and silent.** In a survey of 6,877 adults, 46% had received at least one rejection within ten minutes of applying ([TechRadar](https://techradar.com/pro/job-applicants-know-ai-is-reading-their-cv-and-are-rewriting-the-files-to-get-past-the-first-hurdle)).
- **The usual cause is the form, not the résumé.** Instant rejections typically come from knockout answers on work authorization, years of experience or location ([ATS Verification](https://atsverification.com/blog/rejected-minutes-after-applying/)). Enhancv found only 2 of 25 applicant tracking systems used content-based auto-rejection ([Enhancv](https://enhancv.com/blog/does-ats-reject-resumes/)).
- **Volume makes every application worth less.** Recruiters process about 291 applications per hire, up from about 100 in early 2021 ([Axios, citing Ashby](https://www.axios.com/2026/08/21/job-seekers-ai-hiring-ghost-jobs-trust)).
- **Some postings aren't real.** Greenhouse data puts ghost jobs at about 18–22% of postings in a typical quarter ([Axios](https://www.axios.com/2026/08/21/job-seekers-ai-hiring-ghost-jobs-trust)).

Résumé optimizers assume the résumé is the problem. Trackers only record outcomes. Auto-apply tools add to the flood. Nothing indexes the **application questions** themselves or explains **rejection timing**. That is the gap Qualifly fills.

## How it works

```mermaid
flowchart LR
    A[Public job-board APIs<br/>Greenhouse · Lever · Ashby · Workable] --> B[Daily snapshots]
    B --> C[IT-only filter]
    C --> D[LLM normalization<br/>question → knockout type]
    D --> E[(Knockout index)]
    P[Your Answer Profile] --> R{Rule engine}
    E --> R
    R --> V[Verdict per question<br/>Pass · Likely knockout · Unknown]
    M[Forwarded rejection email] --> BB[Black Box Lite]
    B -. posting status .-> BB
    BB --> X[Likely reason<br/>automated · batch close · human · closed]
```

1. **Browse** remote IT jobs with no account. Each posting shows its hard requirements and how fresh it is.
2. **Add your true answers once** (work authorization, location, timezone, years of experience...). They stay in your browser until you sign in.
3. **See your verdict** on every posting: which questions you pass, which would likely knock you out, and the exact source text behind each verdict.
4. **Forward a rejection** and learn the likely reason it happened: an automated knockout, a batch close, human review, or a closed posting.

The LLM only turns messy question text into a fixed structure. Plain, tested code makes every decision, so verdicts are repeatable and explainable.

## Who it's for first

People applying to **remote IT roles**, especially candidates outside the US and recently laid-off engineers who send high volumes of applications.

Roles in scope for the MVP: software engineers (backend, front-end, full-stack, mobile), DevOps, SRE and platform engineers, QA and SDETs, data engineers, ML/AI engineers, security engineers, product designers and product managers. See [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md#it-only-scope).

## Release 1 (MVP) at a glance

| # | Module | What it does |
|---|---|---|
| 0 | **Public job board** | Remote IT jobs, searchable and filterable, no sign-in needed |
| 1 | **Answer Profile** | Your true answers to each knockout type, stored privately |
| 2 | **Knockout Check** | Paste a job link and get a verdict per application question, with source text |
| 3 | **Knockout-aware search** | Hide jobs you would be knocked out of |
| 4 | **Radar** | When a posting was first seen, last changed and reposted, stated as facts |
| 5 | **Black Box Lite** | Forward a rejection email and get the likely reason |

Full requirements, acceptance criteria and the build schedule: [`docs/MVP_PLAN.md`](docs/MVP_PLAN.md).
Later releases (company pages, pooled insights, browser extension, recruiter product): [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Principles

- **Honest by design.** Qualifly never suggests changing a truthful answer. When a knockout is likely, it suggests honest alternatives instead.
- **"Likely", with evidence.** Every inference is labeled as likely and shows the evidence behind it. An honest "unknown" beats a wrong verdict.
- **Facts, not accusations.** Radar says "open 94 days, reposted twice", never "fake job".
- **Official public APIs only.** No scraping of LinkedIn, Indeed or sites whose terms forbid it.
- **Private by default.** Minimum data, encrypted, never sold, never shared with employers, never used to train models. Export or delete everything at any time.
- **No auto-apply. Ever.** It deepens the volume problem Qualifly exists to reduce.

## Documentation

| Doc | Contents |
|---|---|
| [`docs/MVP_PLAN.md`](docs/MVP_PLAN.md) | Release 1 scope, modules, acceptance criteria, metrics, build schedule, launch gates |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Release 2 and the paid recruiter product |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Components, data flow, proposed stack, hosting, AI approach and evaluation |
| [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) | Which job sources are used and why, terms verdicts, IT-only filter |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Decision log: every major choice with its reason and evidence |
| [`docs/BUILD_LOG.md`](docs/BUILD_LOG.md) | Public build log: what was built, what broke and what it cost, by date |
| [`docs/specs/`](docs/specs/) | One spec per module, each settled in a grill-me session before any code |
| [`docs/SETUP.md`](docs/SETUP.md) | One-time account and secret setup |
| [`prototypes/`](prototypes/) | Early working code: the IT-only role filter and the first company seed list |

## Repository layout

The code doesn't exist yet. The planned layout is:

```
qualifly/
├── apps/
│   ├── web/          # Public job board, Answer Profile, checks (deployed to Cloudflare Workers)
│   └── jobs/         # Scheduled jobs run by GitHub Actions (crawl, normalize, Radar)
├── packages/
│   ├── core/         # Shared types and contracts (Zod)
│   ├── db/           # Database schema and migrations
│   ├── platform/     # Adapters: logging, settings, encryption, storage, LLM
│   ├── sources/      # One connector per job board (Greenhouse, Lever, Ashby, Workable)
│   ├── knockouts/    # LLM normalization of questions
│   ├── rules/        # Answer Profile and rule engine
│   └── evals/        # Labeled question set + accuracy checks run in CI
├── prototypes/       # Early experiments (current)
└── docs/
```

## Hosting

The MVP runs on Cloudflare's free tier at `app.qualifly.workers.dev`, with scheduled jobs on GitHub Actions and the database on Neon Postgres. A custom domain comes later, when email forwarding and branded Google sign-in need one. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#hosting).

## License

Not chosen yet. Until a license is added, all rights are reserved.
