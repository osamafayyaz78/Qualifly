# @qualifly/web

Astro (server output) with React islands, deployed as the Cloudflare Worker `app` → https://app.qualifly.workers.dev

- `cloudflare.config.ts`: Worker name, R2 binding `RAW_SNAPSHOTS`, secret `DATABASE_URL`, `APP_VERSION`. Configured for Cloudflare's `cf` CLI (Astro's adapter v15 no longer uses Wrangler).
- `src/pages/api/[...path].ts` forwards every `/api/*` request to the Hono app in `src/api/app.ts`.
- **Registration point:** `src/api/routes.ts`, one `app.route(...)` line per spec. Feature code goes in `src/features/<spec>/`.
- `GET /api/health` → `{ status, db, storage, version, lastCrawlAt }`, 200 when healthy, 503 when degraded.

Local: put `DATABASE_URL=...` (Neon `dev` branch) in `apps/web/.dev.vars`, then `pnpm --filter @qualifly/web dev`.
Tests: `pnpm --filter @qualifly/web test` (Hono, with fakes or `TEST_DATABASE_URL`), `test:e2e` (Playwright against `astro preview`).
