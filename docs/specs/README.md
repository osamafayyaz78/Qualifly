# Module specs

Every module gets a spec here before any code is written for it. Each spec is settled in a grill-me session with Osama, then goes through a pull request that Osama merges. No implementation starts until **every** spec is Approved (see `CLAUDE.md`).

## Status

| Spec | Owns | Wave | Status |
|---|---|---|---|
| [00 Foundation](00-foundation.md) | Repo setup, `packages/core`, `packages/db`, `packages/platform`, CI/CD, app skeletons | 0 | **Approved (amended)**, built |
| [01 Ingestion](01-ingestion.md) | `packages/sources`: ATS connectors, daily crawl, snapshots, change events, IT filter, retention job | 1 | **Approved**, built (ahead of 02 and 03, D32) |
| [02 Normalization & evals](02-normalization.md) | `packages/knockouts`, `packages/evals`: LLM classification, question cache, review queue, eval set, CI accuracy gate | 1 | **Approved**, built |
| 03 Answer Profile & rule engine | `packages/rules`: profile schema, encryption use, guest storage, verdict computation | 1 | Not started |
| 04 Radar | First seen, last changed, closed and repost facts | 2 | Not started |
| 05 Job board | Public list and job pages, filters, onboarding | 2 | Not started |
| 06 Knockout Check | Paste-a-link flow, on-demand indexing | 3 | Not started |
| 07 Search | Search index, "hide likely knockouts" | 3 | Not started |
| 08 Black Box Lite | Pasted or forwarded email, parsing, rejection-mechanism rules | 2 | Not started |
| 09 Platform | Sign-in, privacy center, analytics | 2 | Not started |

Statuses: Not started → In grilling → Approved → Approved (amended).

## Build waves

1. **Wave 0:** 00 alone.
2. **Wave 1:** 01, 02, 03 in parallel.
3. **Wave 2:** 04, 05, 08, 09 in parallel.
4. **Wave 3:** 06, 07.

Each sub-agent works on its own branch `spec/NN-name` in a git worktree and opens a pull request. CI must pass and an independent review agent checks it against the spec before Osama merges.

## Changing an approved spec

When a later session needs a change to an earlier spec, amend that spec in the same pull request, mark it **Approved (amended)** and add a line to its changelog. A change that would break settled work gets a short re-grill of just that point.

## Template

Every spec uses these sections:

1. Purpose and scope
2. Out of scope
3. Depends on
4. Owns
5. Interfaces (exact types, routes, events)
6. Data (tables read and written)
7. Behaviour and rules
8. Edge cases and failure modes
9. Non-functional requirements
10. Acceptance criteria (checkboxes)
11. Test plan
12. Decisions made in the grilling session

An approved spec has no open questions.
