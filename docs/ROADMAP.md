# Qualifly roadmap

| Release | Audience | What ships | Target |
|---|---|---|---|
| **Release 1 (MVP)** | Job seekers, free | Public job board, Answer Profile, Knockout Check, knockout-aware search, Radar, Black Box Lite | Public beta, early February 2027 |
| **Release 2** | Job seekers, free and Pro | Gate Reports, Black Box Insights, Clearance Map, Market Weather, browser extension, alerts, Gmail connect, Flight Plan | March–April 2027 |
| **Qualifly for Recruiters** | Companies, paid | Eligibility Widget, Knockout Rule Audit, Claimed Gate Reports, Market Benchmark, Reason Codes | Paid pilots from May 2027 |

Release 1 details: [MVP_PLAN.md](MVP_PLAN.md).

## Release 2

Release 2 turns individual use into shared insight. Each module needs either data volume from Release 1 users or a review step that would slow the MVP down. If Release 1 data shows weak demand for a module, cut it rather than ship everything.

| Module | What it does | Why it waits | Free or Pro |
|---|---|---|---|
| **Gate Reports** | A public page per company: common knockout types, share of remote roles needing specific work authorization, typical posting lifespan, repost rate | Needs enough postings per company to be accurate, plus a wording review so pages state facts, not accusations | Free (drives search traffic) |
| **Black Box Insights** | Pooled, anonymized rejection-timing patterns per company ("70% of reported rejections arrived within an hour") | Needs enough reports per company to protect privacy; shown only above a minimum group size (10 reports to start) | Free summary, Pro detail |
| **Clearance Map** | Evidence of hiring in the user's country (public employee locations, employer-of-record use, posting fine print) and timezone requirements | Combines several data sources, each needing a terms check | Pro |
| **Market Weather** | A weekly report from the whole dataset, such as the share of remote backend roles requiring US work authorization | Needs months of snapshots to show trends | Free |
| **Browser extension** | Shows the verdict on the job page itself, before the user starts the form | Store review and permission design take time; the web app proves value first | Free |
| **Alerts** | Notifies the user when a new posting matches their search and they pass every knockout | Needs stable search and verdict quality first | Daily digest free, instant alerts Pro |
| **Gmail connect** | Finds confirmations and rejections automatically instead of forwarding | Requires Google's restricted-scope verification and security assessment | Pro |
| **Flight Plan** | Compares the user's money runway with their pipeline and flags when to change strategy | Needs pipeline data and careful wording so it isn't financial advice | Pro |
| **More job sources** | Other application systems with official public APIs | Each needs an API and terms review | Free |

**Pricing hypothesis.** The core stays free because many users are out of work. Pro at about $8–12 a month with lower regional pricing, tested on the waitlist before launch. No ads, no selling candidate data, no paywall on the core check.

## Qualifly for Recruiters (paid)

One outcome: **fewer ineligible applicants and clearer screening**, using the same knockout data candidates already rely on. It comes after the candidate product, because the candidate side creates the data and the public pages that make companies care.

| Module | What it does | Why companies want it |
|---|---|---|
| **R1. Eligibility Widget** | An embeddable check on the company's careers page. Candidates privately see whether they meet the hard requirements before applying. The company sees aggregate counts only | Recruiters face about 291 applications per hire ([Axios](https://www.axios.com/2026/08/21/job-seekers-ai-hiring-ghost-jobs-trust)); when LinkedIn showed candidates how well they qualified, underqualified applications fell 10% ([eWeek](https://www.eweek.com/de/news/ai-job-applications-linkedin/)) |
| **R2. Knockout Rule Audit** | Replays past applicants through each screening rule, samples the rejected for human review, and reports how many qualified people each rule removed, plus adverse-impact risk | Knockout rules are rarely measured, and automated filters have drawn discrimination lawsuits |
| **R3. Claimed Gate Report** | Companies verify their public page, add context, correct errors and publish commitments such as a reply time | Turns public pages into an employer-brand opportunity |
| **R4. Market Benchmark** | Compares a company's knockout rules, posting lifespans and repost rates with peers hiring for similar roles | Shows whether requirements are narrower than the market's |
| **R5. Reason Codes** | An ATS integration that attaches a structured, legally reviewed reason to each rejection, shown to the candidate in Black Box | Closes the loop between both sides of the product |

**Packaging (hypothesis):** Starter (Widget + Claimed Gate Report, flat monthly fee), Growth (+ Rule Audit and Benchmark, priced by open roles), Enterprise (everything + Reason Codes and ATS integrations, annual). Prices are validated in paid pilots with 3–5 startups before publishing.

## Gates between releases

| Gate | Pass condition | If it fails |
|---|---|---|
| Before Release 2 public pages | Enough indexed postings per company, minimum group size of 10 for pooled stats, legal review of page wording | Keep Gate Reports private or unbranded |
| Before recruiter pilots (May 2027) | At least 2,000 weekly active checkers and 3 startups agreeing to a paid pilot | Stay candidate-only and keep growing usage |
