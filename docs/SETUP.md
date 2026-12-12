# One-time setup

The accounts and secrets only Osama can create. Do this once, before Wave 0 (Spec 00) is built. It takes about 20–30 minutes. Never paste a secret into a chat, an issue or a commit.

## 1. GitHub

- [x] **Protect `main`**: Settings → Rules → Rulesets → new branch ruleset "Protect main", Active, empty bypass list, target the default branch, tick "Require a pull request before merging" (0 required approvals), "Restrict deletions", "Block force pushes".
- [ ] **After Spec 00's CI has run once:** edit the ruleset, tick "Require status checks to pass", and select the `ci` check.

## 2. Cloudflare (free plan)

1. Create an account at [dash.cloudflare.com](https://dash.cloudflare.com/) if you don't have one.
2. **Workers subdomain:** Workers & Pages → choose your `*.workers.dev` subdomain. The site will live at `qualifly.<subdomain>.workers.dev`.
3. **R2 bucket:** R2 → Create bucket → name `qualifly-raw`. Then Settings → Object lifecycle rules → add a rule that deletes objects **30 days** after upload.
4. **R2 access key for the jobs:** R2 → Manage R2 API tokens → Create token with "Object Read & Write" on `qualifly-raw`. Copy the **Access Key ID**, **Secret Access Key** and your **Account ID**.
5. **Deploy token for GitHub Actions:** My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template. Restrict it to your account. Copy the token.

## 3. Neon (free plan)

1. Create an account at [neon.com](https://neon.com/).
2. Create a project named `qualifly` in region **AWS US East 1 (N. Virginia)**.
3. The default branch is `main` (production). Create a second branch named `dev` from it (local development).
4. Copy the connection string for each branch (Dashboard → Connect). These are `DATABASE_URL` values.

## 4. Anthropic

1. Create an API key at [console.anthropic.com](https://console.anthropic.com/).
2. **Set a monthly spending limit** (Settings → Limits) of about $10. This backs up Qualifly's own cap.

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
| `ANTHROPIC_API_KEY` | From step 4 |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | From step 2.4 |
| `R2_BUCKET` | `qualifly-raw` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | From step 2.5 and 2.4 |
| `CRAWLER_CONTACT` | A contact URL or email for the crawler's User-Agent |

**Cloudflare Worker secrets** (set once the Worker exists after the first deploy; run from `apps/web`):

```bash
npx wrangler secret put DATABASE_URL
npx wrangler secret put PROFILE_ENCRYPTION_KEY
npx wrangler secret put PROFILE_ENCRYPTION_KEY_VERSION
```

**Local development:** copy `.env.example` to `.env` (jobs) and `apps/web/.dev.vars` (website), and fill in the Neon **`dev`** branch connection string. Both files are git-ignored.

## 7. If scheduled jobs stop running

GitHub disables scheduled workflows in a public repo after 60 days without repository activity. If the site shows "data may be stale", go to the repo's **Actions** tab, open each disabled workflow, and click **Enable workflow**.
