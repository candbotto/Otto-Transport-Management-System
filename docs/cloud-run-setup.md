# Moving the OTMS backend from Render to Google Cloud Run (free tier)

Why: Render's free plan gives the server 15% of one processor and puts it to sleep (30–60 s wake-up).
Cloud Run gives a full processor while it answers, wakes in a few seconds, and stays inside Google's monthly free
allowance for an app this size (about 2 million requests, 180,000 vCPU-seconds and 360,000 GiB-seconds a month in
request-based mode). It runs in the same Google project as the `otto-worker` service account, so **no Google key
is stored anywhere** – the server runs as that account.

Nothing changes in the modules, the Google Sheets or the users. Render keeps running until the switch.

## Part 1 – what only the owner can do
1. **Billing**: console.cloud.google.com → project **otto-transport** → Billing → link a billing account
   (a card once, for verification; the free allowance is used first).
2. **Sign in** to Google in Claude's cloud browser when asked (you type the password yourself in the sign-in card).

Everything else is automatic: `scripts/cloud-run-bootstrap.sh`, run once in Google Cloud Shell, turns on the
services, creates the `github-deploy` account and its permissions, the keyless GitHub sign-in (Workload Identity
Federation, limited to this repository), three random secrets straight into Secret Manager (never shown) and a
₹100 budget alert. It prints only the non-secret values that go into the GitHub repository variables.

## Part 2 – Claude does these
- Deploy with `.github/workflows/cloud-run.yml` (Mumbai region, 1 instance at most, 1 vCPU / 1 GiB, sleeps when idle).
- Test sign-in, lists, saves and reports against the test sheet on the new address while Render still serves the app.
- Only after your OK: point the website (`frontend/js/config.js`) and the keep-awake job (`BACKEND_URL`) to Cloud Run,
  then suspend Render (suspended, not deleted – it can come back).

## How it stays free
- Request-based CPU: billed only while answering requests; an idle server costs nothing and sleeps.
- At most one instance; no minimum instance (a minimum instance would be billed all day).
- Background work (Reminder-sheet sync, monthly archive) runs inside a request from the GitHub keep-awake job
  (`POST /api/v1/jobs/daily`, protected by `JOBS_TOKEN`, which the job reads from Secret Manager with the keyless
  sign-in), because Cloud Run gives no processor between requests.
- The ₹100 budget alert tells you long before anything adds up.
