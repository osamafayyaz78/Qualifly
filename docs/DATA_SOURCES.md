# Data sources

Qualifly only reads **documented public endpoints** whose terms allow it, respects rate limits, and reads each board at most once a day. Every posting links back to the employer's own application page.

Last reviewed: 12 Dec 2026.

## Rules for every source

1. Use only documented public endpoints. No logins, no scraping of sites whose terms forbid it.
2. Read each board at most once a day, cache the result, and back off on rate-limit responses. Workable is read one request at a time, at least a second apart, after rate-limit responses in November 2026.
3. Review a source's terms before adding it, and record the verdict in this file.
4. Show the attribution each source asks for.
5. Act on any removal request from a company or source within 48 hours.

## Primary sources: company job boards (ATS public APIs)

These are the core of Qualifly. Each company's own board is read directly, so the data is first-hand and current.

| ATS | Public endpoint | What it gives | Application questions? |
|---|---|---|---|
| **Greenhouse** | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true`, and per job `.../jobs/{id}?questions=true` | Postings, plus custom questions, location questions and compliance questions ([docs](https://developers.greenhouse.io/job-board)). Checked 18 Dec 2026: eligibility questions are custom questions (`question_<id>` fields, e.g. US state of residence, visa sponsorship); `location_questions` are only a hidden latitude/longitude and a free-text location box | **Yes**, official |
| **Lever** | `api.lever.co/v0/postings/{slug}?mode=json` (EU: `api.eu.lever.co`) | Posting text, team, location, commitment ([guide](https://dev.to/zsevic/integration-with-lever-public-jobs-api-2mnn)) | Not confirmed; use description extraction |
| **Ashby** | `api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true` | Postings and published compensation ([docs](https://developers.ashbyhq.com/docs/public-job-posting-api)) | Not confirmed; use description extraction |
| **Workable** | `apply.workable.com/api/v1/widget/accounts/{slug}?details=true` | Postings with descriptions | Not confirmed; use description extraction |

SmartRecruiters and Recruitee also have public posting APIs. They are candidates for Release 2 once each has a terms review.

### Company seed list

The MVP starts from 500–1,000 companies hiring for IT roles and grows as users submit job-board links. The first batch is in [`prototypes/seed-companies.js`](../prototypes/seed-companies.js):

| Group | Count | Notes |
|---|---|---|
| Public API confirmed, ready to index | 35 | e.g. Kong, HighLevel, Zapier, Synthesia, RevenueCat, Phantom, Metabase, Oyster, Pulumi |
| Workable account with no open jobs (12 Dec) | 10 | Re-check weekly; drop after a month empty |
| No public ATS API | 17 | Own careers page or API turned off; skipped for now |
| Staffing firms and talent marketplaces | 6 | Indexed only if labeled as staffing |

Y Combinator startups are reached through their own Greenhouse or Ashby boards, not through Work at a Startup, which has no public API and requires a YC account to apply.

## Supplementary sources: remote job boards

Optional in Release 1. Used only where the board publishes an API for this purpose, and always with its attribution.

| Board | Verdict | Conditions |
|---|---|---|
| **4dayweek.io** | Use | Free public API; asks for a link back to 4dayweek.io ([developers page](https://www.4dayweek.io/developers)) |
| **Arbeitnow** | Use | Free public API; asks users not to abuse it and to link back |
| **Jobicy** | Use with attribution | Keep attribution; never present listings as our own |
| **RemoteOK** | Use with attribution | Followed link back and credit to Remote OK; no logo use |
| **Hacker News "Who is hiring"** | Use | Monthly threads via the public Algolia API; link to the original comment |
| **Working Nomads** | Check terms first | Has an open JSON feed but no published API terms |

## Sources we do not use

| Source | Reason |
|---|---|
| **We Work Remotely** | API terms bar products that compete with or replace WWR, and forbid storing its data ([terms](https://weworkremotely.com/api-terms-and-guidelines)). Not requested |
| **Himalayas** | Terms reportedly forbid redistribution to job boards or aggregators. Not requested |
| **Remotive** | Terms forbid using listings to collect signups and third-party sites; site terms forbid scraping |
| **LinkedIn, Indeed, Glassdoor, Google Jobs, Dice** | Terms forbid scraping |
| **Wellfound (AngelList), FlexJobs, remote.co, Work at a Startup** | Login or paywall required; no public API |
| **Upwork, Outsourcely** | Freelance marketplaces, not job boards |
| **Talent.com, DailyRemote, Remote4U, NoDesk, JustRemote, Dynamite Jobs, Remote Circle, Pangian, FindAsync, Werk, 100 Telecommute** | Mostly repost other boards' jobs, which creates duplicates without new data |
| **Remote Workmate, Arc.dev, Uplers, Crossover** | Talent marketplaces or staffing firms, not employers' boards |
| **Remote Writers** | Writing jobs, outside the IT scope |

## IT-only scope

Qualifly indexes **IT roles only**. The filter works on the job **title**, because descriptions of sales and marketing jobs mention "engineers", "APIs" and "AI" constantly. Code: [`prototypes/it-filter.js`](../prototypes/it-filter.js).

**Core roles (shown by default)**

| Track | Examples |
|---|---|
| Software engineering | Backend, front-end, full-stack, mobile, SDE, forward-deployed engineer |
| DevOps / SRE / platform | Site reliability, DevOps, platform, infrastructure, cloud, CI/release |
| QA / SDET | QA engineer, SDET, test automation, quality infrastructure |
| Data engineering | Data engineer, analytics engineer, database engineer |
| ML / AI | Machine learning engineer, data scientist, applied AI, research engineer |
| Security engineering | AppSec, security engineer, detection, infrastructure security |
| Product design | Product designer, UX designer, UX researcher, design systems |
| Product management | Product manager, product owner, technical product lead |
| Engineering leadership | Engineering manager, director or VP of engineering, CTO |

**Adjacent roles (behind a toggle, off by default):** solutions and sales engineers, technical support, IT operations, technical program and project managers, data and product analysts, developer relations.

**Excluded:** sales, account management, customer success, product marketing, brand and graphic design, recruiting, finance, legal, and placeholder posts such as "talent community" or "general application".

**Test result (12 Dec 2026):** on 456 real titles from 28 company boards, about 200 were core IT, about 40 adjacent and about 210 excluded, with manual review of every group.
