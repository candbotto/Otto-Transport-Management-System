# Deployment and rollback

Updated 30 Dec 2026 (audit, priority 1).

## How a change goes live

1. Work is done on a branch (`feature/**` or `audit/**`) and opened as a pull request into `develop`.
2. CI (`.github/workflows/ci.yml`) runs on the pull request and again on the push to `develop`:
   - secret check, syntax check, backend tests (Node and Cloudflare builds), worker bundle build;
   - dependency audit (`npm audit --omit=dev --audit-level=high`) on the exact versions in `backend/package-lock.json`;
   - screen tests in Chromium for every role and a phone, on fake data.
3. Only on a push to `develop`, and only if **all** of the above passed:
   - `deploy-backend` calls `cloudflare.yml` (when `backend/` changed) and checks the live API afterwards;
   - `deploy-frontend` calls `pages.yml` (when `frontend/` changed) and checks the live site afterwards.
4. If anything fails, nothing is published and the live site stays on the last good version.

Dependencies are installed with `npm ci` from `backend/package-lock.json`, so every build uses the same versions.
To update a package: change `backend/package.json`, run `npm install` locally, commit both files.

## Manual redeploy

Actions tab → "Deploy backend to Cloudflare" or "Publish frontend to GitHub Pages" → Run workflow → branch `develop`.
Use this only to redeploy a version that already passed CI.

## Rollback

- **Frontend:** revert the bad commit on `develop` (pull request, then merge). CI publishes the previous version.
  Pages keeps the scripts of the last 5 publishes, so pages already open keep working meanwhile.
- **Backend:** revert the bad commit on `develop` the same way. For an emergency, Cloudflare dashboard →
  Workers → `otms-backend` → Deployments → pick the previous deployment → Rollback (takes effect in seconds).
- **Data:** see the daily backup in Admin › Storage (30 days kept). Sheets also keep their own version history
  (File → Version history) for each spreadsheet.

## Branch protection (recommended settings for `develop`)

Settings → Branches → Add rule → branch name `develop`:
- Require a pull request before merging (0 approvals is fine for a single owner).
- Require status checks to pass: `backend`, `screens`.
- Do not allow force pushes; do not allow deletions.

## Website on Cloudflare and admin Google sign-in (30 Dec 2026, audit priority 4)

**Website.** Every change that passes CI on `develop` is published to two places:
- https://otms-web.candb-otms.workers.dev – Cloudflare (`.github/workflows/web.yml`, Worker `otms-web`, files only,
  with security headers). This is the address to give staff.
- https://candbotto.github.io/Otto-Transport-Management-System/ – the old address. Since 30 Dec 2026 it only shows
  "OTMS has moved" and opens the new address (same screen). It stops when the repository is made private (CI then
  skips this step by itself).

To make the repository private (owner): GitHub › Settings › General › Danger Zone › Change visibility › Private.
Do this only after staff use the Cloudflare address. Nothing else needs changing: the deploys use secrets that stay.

**Google sign-in for Super Admin and Admin.** Two Cloudflare variables on the `otms-backend` Worker
(Cloudflare › Workers & Pages › otms-backend › Settings › Variables and secrets, type Text):
1. `GOOGLE_OAUTH_CLIENT_ID` – the Client ID of a Google OAuth "Web application" client whose Authorised JavaScript
   origins are `https://otms-web.candb-otms.workers.dev` and `https://candbotto.github.io`. Not a secret. With this,
   the sign-in page shows "Sign in with Google" for everyone whose OTMS email matches their Google account.
2. `ADMIN_GOOGLE_ONLY` = `yes` – only after each Super Admin and Admin has signed in with Google once. From then on
   their passwords stop working (password sessions end at the next refresh); other roles keep passwords.

Turn on Google 2-Step Verification on those Google accounts. Emergency: delete `ADMIN_GOOGLE_ONLY` (or set `no`) in
Cloudflare and passwords work again at once. The switch does nothing while Google sign-in is off.
