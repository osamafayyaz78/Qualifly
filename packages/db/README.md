# @qualifly/db

Drizzle schema, migrations and connections (Spec 00 §6).

| Export | Use |
|---|---|
| `createWorkerDb(url)` | Cloudflare Workers: Neon serverless driver over HTTP (no interactive transactions) |
| `createNodeDb(url)` → `{ db, close }` | Node jobs: `postgres.js` direct connection |
| `Db` | Shared Drizzle type; write query code once against it |
| Tables (`companies`, `postings`, …) and `schema` | From `src/schema.ts` |
| `eq`, `and`, `sql`, `inArray`, … | Re-exported query helpers. Import them from here, not from `drizzle-orm`, so there is one Drizzle instance |

## Migrations

- Change `src/schema.ts`, then `pnpm db:generate --name <what>`; commit the SQL and `migrations/meta`.
- Files are prefixed with a UTC timestamp, so parallel specs never collide.
- **Expand and contract only:** add tables, nullable columns or columns with defaults, indexes. Remove or rename only in a later migration once no deployed code uses the old shape.
- Apply: `DATABASE_URL=... pnpm db:migrate` (CI and the deploy workflow do this automatically).
- Enumerated values are `text` validated by Zod enums in `@qualifly/core`; no Postgres enum types.

Tests in `src/db.test.ts` run against `TEST_DATABASE_URL` and are skipped without it.

Spec 02 (`normalization` migration): `questions.conditions` (array, replaces `condition`), `method`, `attempts`, `last_error`; `postings.language`, `normalization_attempts`; `llm_usage.cache_write_tokens`, `cache_read_tokens`; settings `llm.concurrency` and `normalize.max_minutes`.
