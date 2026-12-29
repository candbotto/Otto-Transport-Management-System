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
