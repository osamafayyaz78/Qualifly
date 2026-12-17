# Qualifly MVP plan (Release 1)

Release 1 delivers the whole promise in its simplest form: **know which question will reject you before you apply, and understand why you were rejected afterwards.** It uses only public job-board data plus what the user chooses to share.

- **Audience:** job seekers applying to remote IT roles. Free.
- **Target:** private alpha from 18 Jan 2027, public beta in early February 2027.
- **Hosting:** Cloudflare free tier, `app.qualifly.workers.dev` (see [ARCHITECTURE.md](ARCHITECTURE.md#hosting)).

## Contents

1. [Goals and non-goals](#1-goals-and-non-goals)
2. [Knockout types](#2-knockout-types)
3. [Modules](#3-modules)
4. [Platform requirements](#4-platform-requirements)
5. [Success metrics](#5-success-metrics)
6. [Build schedule](#6-build-schedule)
7. [Launch gates](#7-launch-gates)
8. [Out of scope](#8-out-of-scope)
9. [Open questions](#9-open-questions)

---

## 1. Goals and non-goals

**Goals**

- Tell a job seeker, before they apply, which questions on a posting would knock them out given their true answers.
- Explain a rejection by its likely mechanism: automated knockout, batch close, human review or posting closed.
- Cut wasted applications, so people spend their time on roles they can actually get.
- Earn trust by showing the source text behind every verdict and keeping personal data private by default.

**Non-goals**

- Helping anyone change a truthful answer or game a screening system.
- Auto-applying to jobs.
- Rewriting résumés, interview coaching, or job tracking for its own sake.

## 2. Knockout types

Every module uses one fixed list, so verdicts are consistent and explainable:

| # | Knockout type | Example question or requirement |
|---|---|---|
| 1 | Work authorization in a country | "Are you legally authorized to work in the United States?" |
| 2 | Visa sponsorship needed | "Will you now or in the future require sponsorship?" |
| 3 | Current location or residency | "Which country do you currently reside in?" |
| 4 | Timezone or working-hours overlap | "Can you work 9am–5pm Eastern Time?" |
| 5 | Onsite, hybrid or relocation | "Are you willing to relocate to London?" |
| 6 | Minimum years of experience | "5+ years of backend experience" |
| 7 | Degree or field of study | "BS in Computer Science or equivalent" |
| 8 | Certification or license | "Active AWS Solutions Architect certification" |
| 9 | Security clearance | "Active TS/SCI clearance required" |
| 10 | Salary expectation | "What are your salary expectations?" |
| 11 | Start date or notice period | "Can you start within 30 days?" |
| 12 | Language | "Fluent German required" |
| 13 | Other required yes/no questions | Any other required screening question |

## 3. Modules

### Module 0: Public job board (no sign-in)

**User story.** As a visitor, I can browse remote IT jobs and see each posting's hard requirements without creating an account.

**Requirements**

- The home page is a searchable list of remote IT roles from the indexed job boards (see [DATA_SOURCES.md](DATA_SOURCES.md)), with filters for role, seniority, the regions a role is open to, and posting age.
- Every posting shows, without sign-in, its Radar facts (first seen, last changed, reposts) and a requirement summary such as "asks about US work authorization" or "5+ years required", with the source text.
- The Apply button always opens the employer's own application page. Qualifly never hosts or submits applications.
- Job pages and listing pages are rendered on the server so search engines can index them.
- A visitor can fill in an Answer Profile without an account. It is stored only in their browser until they sign in, and personal verdicts then appear on every posting. If the browser blocks storage, browsing still works.
- Sign-in is required only where an account is needed: Black Box forwarding, saving jobs across devices, and alerts.

**Onboarding flow**

1. On the first visit, a short welcome screen offers **"Check which jobs you qualify for (2 minutes)"** as the main button and **"Just browse remote jobs"** as a clearly visible second option.
2. Visitors who browse see a slim, dismissible prompt on job pages: "Add your answers to see if you'd pass this job's screening."
3. Once a visitor has filled in answers or saved a few jobs, offer sign-in so they keep them across devices. Browsing is never blocked by a sign-up wall.

**Acceptance criteria**

- [ ] A visitor can search, filter and open any job without signing in.
- [ ] The browse option is visible on the first screen, with no extra clicks.
- [ ] Answers entered as a guest carry over intact when the visitor signs up.

**Why.** It removes the cold-start problem: the job data comes from public APIs, not from users, so the product is useful on day one with zero signups. Public job pages also bring search traffic and give LinkedIn posts a link that works instantly.

### Module 1: Answer Profile

**User story.** As a job seeker, I record my true answers once, so every check is personal and instant.

**Requirements**

- Fields cover each knockout type: countries where the user is authorized to work, sponsorship need, current country and timezone, willingness to relocate or work onsite, years of experience overall and by skill, degree, certifications, clearance, salary range (optional and private), notice period, languages.
- Every field is optional. A missing answer gives an "unknown" verdict, never a guess.
- The profile is stored encrypted, never shown to anyone else, and can be exported or deleted at any time.

**Acceptance criteria**

- [ ] A new user can complete the core fields in under 3 minutes.
- [ ] Changing a field immediately updates every saved check.

### Module 2: Knockout Check

**User story.** As a job seeker, I paste a job link and see, before I apply, which questions would likely knock me out and why.

**Requirements**

- Accept links from Greenhouse, Lever, Ashby and Workable job boards, and offer the same check from search results.
- **Greenhouse:** read the official application questions. The public Job Board API returns a posting's custom questions and location questions with `questions=true` ([Greenhouse developer docs](https://developers.greenhouse.io/job-board)).
- **Lever, Ashby, Workable:** read the posting text through their public posting APIs and extract requirement statements such as "must be authorized to work in the US". Label these **"from the job description"**, because their application-form questions are not confirmed to be public.
- Classify each question or requirement into a knockout type, then compare it with the Answer Profile.
- Show one verdict per question: **Pass**, **Likely knockout** or **Unknown**, each with the exact source text.
- Never suggest changing an answer. When a knockout is likely, suggest honest options: similar roles at the same company without that requirement, or matching roles elsewhere.

**Acceptance criteria**

- [ ] A check returns in under 3 seconds for indexed postings and under 10 seconds for new ones.
- [ ] Classification reaches 90% accuracy or better on a labeled set of at least 300 real questions before launch.
- [ ] Every verdict links to its source text and posting.

### Module 3: Knockout-aware search

**User story.** As a job seeker, I search jobs and hide the ones I would be knocked out of.

**Requirements**

- Index a seed list of 500 to 1,000 companies hiring for IT roles, growing as users submit new job-board links.
- Filter by role, seniority, remote or onsite, and **"hide likely knockouts for me"**.
- Show each result's verdict summary and Radar activity badge.

**Acceptance criteria**

- [ ] Search results update within 24 hours of a posting changing.
- [ ] The filter never hides a posting whose verdicts are all Unknown. It only hides confirmed likely knockouts.

### Module 4: Radar (basic)

**User story.** As a job seeker, I see how fresh and active a posting is before I invest time in it.

**Requirements**

- Snapshot every indexed board daily and record when each posting was first seen, last changed and closed.
- Detect likely reposts: the same title at the same company reappearing under a new ID within 60 days.
- Show signals as facts ("open 94 days, reposted twice"), never as a "ghost job" accusation.

**Acceptance criteria**

- [ ] Snapshots are no more than 24 hours old for indexed boards.
- [ ] Repost detection is spot-checked on 100 cases before launch.

### Module 5: Black Box Lite

**User story.** As a job seeker, I forward a rejection email and learn the likely reason it happened.

**Requirements**

- Each signed-in user gets a private forwarding address. They forward the application confirmation and the rejection, or paste the text.
- Parse sender, company, role and timestamps from common templates (Greenhouse, Lever, Ashby, Workday), with an LLM fallback for unknown formats.
- Classify the likely mechanism from time-to-rejection, time of day and Radar data:
  - **Likely automated:** minutes after applying, often at night.
  - **Likely batch close:** many rejections at once, or the posting closed.
  - **Likely human review:** days later.
  - **Posting closed or filled.**
- Show the reasoning with each label ("rejected 4 minutes after applying, at 02:11 company time").
- Results stay personal in the MVP. Pooled company statistics wait for Release 2.

**Acceptance criteria**

- [ ] At least 90% of forwarded emails from the top templates are parsed correctly.
- [ ] Every label says "likely" and shows its evidence.

**Why forwarding.** Reading Gmail through its API needs Google's restricted-scope verification, plus a security assessment if the data is stored on servers ([Google](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)). Forwarding avoids weeks of review. Gmail connect moves to Release 2.

> **Dependency:** a private forwarding address needs a domain we own. Until a domain is bought, Black Box Lite works with **paste the email text**. Buy the domain before week 5 of the build, or ship paste-only first.

## 4. Platform requirements

- Sign-in with email or Google (basic profile scopes only), plus onboarding that builds the Answer Profile.
- Privacy center: export all data, delete account and data, see exactly what was forwarded.
- Analytics for the success metrics below, with no third-party ad trackers.
- Personal data encrypted at rest and in transit. LLM calls receive only the text needed, with names and email addresses stripped, through providers that don't train on API data.

## 5. Success metrics

First 8 weeks after the public beta. These are starting hypotheses; revisit after two weeks of data.

| Metric | Target | Why this one |
|---|---|---|
| Activation: signups who complete the Answer Profile and run 3 checks in the first session | 40% | The product only works with a profile |
| Weekly active checkers | 500 | Repeat use, not curiosity |
| Week-4 retention | 25% | A job search lasts months |
| Checks with at least one "likely knockout" | Tracked, no target | How often a wasted application is prevented |
| Rejections forwarded per active user | 2 or more | Whether Black Box Lite is valued |
| Classification accuracy on the labeled set | 90% or higher | Wrong verdicts destroy trust |
| Users saying a check changed what they applied to | 30% or higher | Closest measure of real value |

**Guest metrics:** weekly visitors to the public board, share who fill in answers without signing in, share of those who then sign up. Targets set after two weeks.

## 6. Build schedule

Part-time build. Each week ends with something running.

| Week | Dates | Deliverable |
|---|---|---|
| 0 | 14–20 Dec | **Validation.** 10 interviews with target users, a data post from 200 Greenhouse postings, waitlist page on `app.qualifly.workers.dev` |
| 1 | 21–27 Dec | Repo scaffold and CI. Source connectors (Greenhouse, Lever, Ashby, Workable), daily snapshot job, IT-only filter, database schema |
| 2 | 28 Dec–3 Jan | Knockout taxonomy, LLM normalization with a strict JSON schema and question-hash cache, rule engine, first 150 labeled questions |
| 3 | 4–10 Jan | Public job board: server-rendered list and job pages, filters, Radar facts, guest Answer Profile in the browser |
| 4 | 11–17 Jan | Knockout Check (paste a link), knockout-aware search, sign-in (email and Google), encrypted profile sync |
| 5 | 18–24 Jan | Black Box Lite (forwarding or paste), privacy center, analytics. Labeled set reaches 300. **Private alpha starts** with 20–30 testers |
| 6 | 25–31 Jan | Alpha fixes. Check every beta gate below |
| — | early Feb | **Public beta**: LinkedIn launch post, then Show HN, Product Hunt and relevant communities, following each community's rules |

## 7. Launch gates

| Gate | Pass condition | If it fails |
|---|---|---|
| End of validation week (20 Dec) | At least half of 10 interviewees describe the pain unprompted, and the data post brings real waitlist signups | Revisit the idea before building |
| Before public beta | 90% classification accuracy (no knockout type below 80%), 90% email parse rate, privacy center working | Delay the beta; don't launch with weak verdicts |

## 8. Out of scope

| Not building | Reason |
|---|---|
| Auto-apply | Adds to the flood that makes every application worth less |
| Help changing answers to pass filters | Dishonest, harmful to users if discovered, and a trust risk |
| Résumé rewriting and ATS keyword scores | Crowded, and content-based auto-rejection appears rare |
| Scraping LinkedIn, Indeed or sites whose terms forbid it | Legal risk; official public APIs only |
| Workday career sites | No documented public API confirmed; Workday emails are still parsed by Black Box |
| Storing passwords for application portals | Security risk with little gain |
| Interview preparation, native mobile apps | Not the core promise |

## 9. Open questions

- Do Lever, Ashby or Workable expose application questions anywhere public, and do their terms allow reading them?
- Which email provider handles inbound forwarding, and how long are forwarded emails kept before deletion?
- Final stack choices (see [ARCHITECTURE.md](ARCHITECTURE.md#stack)).
- What price will waitlist users accept for Pro (Release 2), with regional pricing?
