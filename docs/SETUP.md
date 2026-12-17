# One-time setup

The accounts and secrets only Osama can create. Do this once, before Wave 0 (Spec 00) is built. It takes about 30–45 minutes. Never paste a secret into a chat, an issue or a commit.

**What you need now vs later:** sections 1–3 and 5–6 are needed for Wave 0 (Spec 00). Section 4 (Anthropic) is only needed from Wave 1, when Spec 02 starts calling the LLM. Section 7 (your computer) is only needed if you want to run Qualifly locally.

## 1. GitHub

- [x] **Protect `main`**: Settings → Rules → Rulesets → new branch ruleset "Protect main", Active, empty bypass list, target the default branch, tick "Require a pull request before merging" (0 required approvals), "Restrict deletions", "Block force pushes".
- [ ] **After Spec 00's CI has run once:** edit the ruleset, tick "Require status checks to pass", and select the `ci` check.

## 2. Cloudflare (free plan)

1. Create an account at [dash.cloudflare.com](https://dash.cloudflare.com/) if you don't have one.
   - **Add a payment card** (Manage Account → Billing). R2 won't turn on without one, even though Qualifly stays inside the free tier (10 GB storage, 1M writes and 10M reads a month). You're only charged above those limits.
2. **Workers subdomain:** Workers & Pages → choose your `*.workers.dev` subdomain. The site will live at `qualifly.<subdomain>.workers.dev`.
3. **R2 bucket:** R2 → Create bucket → name `qualifly-raw`. Then Settings → Object lifecycle rules → add a rule that deletes objects **30 days** after upload.
4. **R2 access key for the jobs:** R2 → Manage R2 API tokens → Create token with "Object Read & Write" on `qualifly-raw`. Copy the **Access Key ID**, **Secret Access Key** and your **Account ID**.
5. **Deploy token for GitHub Actions:** My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template. Restrict it to your account. Copy the token.

## 3. Neon (free plan)

1. Create an account at [neon.com](https://neon.com/).
2. Create a project named `qualifly` in region **AWS US East 1 (N. Virginia)**.
3. The default branch is `main` (production). Create a second branch named `dev` from it (local development).
4. Copy the connection string for each branch (Dashboard → Connect). These are `DATABASE_URL` values.

## 4. Anthropic (needed from Wave 1)

1. Create an account at [platform.claude.com](https://platform.claude.com/) and an API key (Settings → API keys).
2. **Buy a small amount of prepaid credits** (Settings → Billing → Buy credits), e.g. $5–10. The API is prepaid: with no credits, calls fail.
3. **Leave auto-reload off.** Then your credit balance is a hard ceiling on top of Qualifly's own $10/month cap. Credits expire one year after purchase and aren't refundable, so buy small.

## 5. Encryption key

Generate a random key on your computer (run once, keep the output secret):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

This is `PROFILE_ENCRYPTION_KEY`. Its version, `PROFILE_ENCRYPTION_KEY_VERSION`, is `1`. If you lose this key, encrypted Answer Profiles can't be recovered, so store it in a password manager.

## 6. Where each secret goes

**GitHub** (repo → Settings → Secrets and variables → Actions → New repository secret):

| Secret | Value |
|---|---|
| `DATABASE_URL` | Neon `main` branch connection string |
| `ANTHROPIC_API_KEY` | From step 4 (add when you reach Wave 1) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | From step 2.4 |
| `R2_BUCKET` | `qualifly-raw` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | From step 2.5 and 2.4 |
| `CRAWLER_CONTACT` | A contact URL or email for the crawler's User-Agent |

**Cloudflare Worker secrets** (after the first deploy creates the `qualifly` Worker): Cloudflare dashboard → Workers & Pages → `qualifly` → Settings → Variables and Secrets → Add, type **Secret**:

| Secret | Value |
|---|---|
| `DATABASE_URL` | Neon `main` branch connection string |
| `PROFILE_ENCRYPTION_KEY` | From step 5 |
| `PROFILE_ENCRYPTION_KEY_VERSION` | `1` |

## 7. Your computer (only for running Qualifly locally)

1. Install **Git** and **Node.js 24 LTS** (on Windows, the installer from nodejs.org).
2. Turn on pnpm: `corepack enable` in a terminal.
3. Clone the repo, then run `pnpm install`.
4. Copy `.env.example` to `.env` (jobs) and `apps/web/.dev.vars` (website), and fill in the Neon **`dev`** branch connection string. Both files are git-ignored.
5. Wrangler (Cloudflare's CLI) is installed with the project, so there's nothing extra to install.

## 8. If scheduled jobs stop running

GitHub disables scheduled workflows in a public repo after 60 days without repository activity. If the site shows "data may be stale", go to the repo's **Actions** tab, open each disabled workflow, and click **Enable workflow**.
