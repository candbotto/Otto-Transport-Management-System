# Moving the OTMS backend from Render to Google Cloud Run (free tier)

Why: Render's free plan gives the server 15% of one processor and puts it to sleep (30–60 s wake-up).
Cloud Run gives a full processor while it answers, wakes in a few seconds, and stays inside Google's monthly free
allowance for an app this size (about 2 million requests, 180,000 vCPU-seconds and 360,000 GiB-seconds a month in
request-based mode). It runs in the same Google project as the `otto-worker` service account, so **no Google key
is stored anywhere** – the server runs as that account.

Nothing changes in the modules, the Google Sheets or the users. Render keeps running until the switch.

## Part 1 – only you can do these (about 15 minutes, Google Cloud console, signed in as the project owner)
1. **Billing**: open console.cloud.google.com → project **otto-transport** → Billing → link a billing account
   (a card is needed once for verification; the free allowance applies first).
   Then Billing → Budgets & alerts → create a budget of **₹100** with email alerts at 50% / 90% / 100%.
2. **Turn on APIs** (APIs & Services → Enable): Cloud Run Admin API, Cloud Build API, Artifact Registry API,
   Secret Manager API, IAM Credentials API.
3. **Secrets** (Security → Secret Manager → Create secret). Create three, each a long random value
   (at least 48 characters; a password generator is fine) – they never go into chat or GitHub:
   `otms-jwt-access`, `otms-jwt-refresh`, `otms-jobs-token`.
   Note: new values for the two JWT secrets sign everyone out once at the switch – that is fine.
4. **Deploy account for GitHub** (IAM → Service accounts → Create): name `github-deploy`. Give it the roles
   *Cloud Run Source Developer*, *Service Account User* (on `otto-worker`), *Secret Manager Secret Accessor*.
   Give `otto-worker` the role *Secret Manager Secret Accessor* too.
5. **Let GitHub sign in without a key** (IAM → Workload Identity Federation → Create pool `github`, provider
   `github-oidc`, issuer `https://token.actions.githubusercontent.com`, attribute condition
   `assertion.repository == 'candbotto/Otto-Transport-Management-System'`). Then on `github-deploy` → Permissions →
   grant the pool principal the role *Workload Identity User*.
6. Tell Claude when 1–5 are done. Claude fills in the GitHub repository variables (not secrets – none of these are
   secret) and runs the first deploy:
   `CLOUD_RUN_ENABLED=true`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCP_RUNTIME_SA`, `GCP_REGION=asia-south1`,
   `SPREADSHEET_ID`, `AUTH_SPREADSHEET_ID`, `REMINDER_SHEET_ID`, `ARCHIVE_SPREADSHEET_ID`, `CORS_ORIGINS`.
7. Add the same jobs value as a **GitHub secret** `JOBS_TOKEN` (Settings → Secrets and variables → Actions) – the
   daily job uses it to start the Reminder-sheet sync and the monthly archive check.

## Part 2 – Claude does these
- Deploy with `.github/workflows/cloud-run.yml` (Mumbai region, 1 instance at most, 1 vCPU / 1 GiB, sleeps when idle).
- Test sign-in, lists, saves and reports against the test sheet on the new address while Render still serves the app.
- Only after your OK: point the website (`frontend/js/config.js`) and the keep-awake job (`BACKEND_URL`) to Cloud Run,
  then suspend Render (suspended, not deleted – it can come back).

## How it stays free
- Request-based CPU: billed only while answering requests; an idle server costs nothing and sleeps.
- At most one instance; no minimum instance (a minimum instance would be billed all day).
- Background work (Reminder-sheet sync, monthly archive) runs inside a request from the GitHub keep-awake job
  (`POST /api/v1/jobs/daily`, protected by `JOBS_TOKEN`), because Cloud Run gives no processor between requests.
- The ₹100 budget alert tells you long before anything adds up.
