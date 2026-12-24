#!/usr/bin/env bash
# One-time Google Cloud setup for running the OTMS backend on Cloud Run (free tier, request-based CPU).
# Run it in Google Cloud Shell (console.cloud.google.com → >_ ), signed in as the project owner:
#   bash <(curl -fsSL https://raw.githubusercontent.com/candbotto/Otto-Transport-Management-System/develop/scripts/cloud-run-bootstrap.sh)
# Safe to run again: everything that already exists is left as it is.
# No key or password is printed or stored outside Google: the three secrets are random values created here,
# straight into Secret Manager. GitHub signs in to Google with Workload Identity Federation (no key file).
set -euo pipefail

PROJECT="${PROJECT:-otto-transport}"
REPO="candbotto/Otto-Transport-Management-System"
RUNTIME_SA="otto-worker@${PROJECT}.iam.gserviceaccount.com"
DEPLOY_SA_NAME="github-deploy"
DEPLOY_SA="${DEPLOY_SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
POOL="github"
PROVIDER="github-oidc"
BUDGET_INR="${BUDGET_INR:-100}"

say() { printf '\n== %s\n' "$*"; }
quiet() { "$@" >/dev/null 2>&1; }

gcloud config set project "$PROJECT" >/dev/null
PN="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"

say "1/7 Billing"
BILLED="$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)' 2>/dev/null || true)"
if [ "$BILLED" != "True" ]; then
  echo "Billing is not linked to ${PROJECT} yet. Link a billing account first (Billing → Link a billing account), then run this again."
  exit 1
fi
BILLING_ACCOUNT="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
echo "Billing linked."

say "2/7 Turning on the needed Google services (takes a minute)"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com iamcredentials.googleapis.com sts.googleapis.com billingbudgets.googleapis.com

say "3/7 Deploy account for GitHub (${DEPLOY_SA})"
quiet gcloud iam service-accounts describe "$DEPLOY_SA" || gcloud iam service-accounts create "$DEPLOY_SA_NAME" --display-name="GitHub deploy (OTMS)"
for ROLE in roles/run.admin roles/cloudbuild.builds.editor roles/artifactregistry.admin roles/storage.admin \
            roles/serviceusage.serviceUsageConsumer roles/secretmanager.secretAccessor roles/logging.viewer; do
  quiet gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${DEPLOY_SA}" --role="$ROLE" --condition=None
done
# It may deploy the service to run as otto-worker (the account the Google Sheets are shared with).
quiet gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" --member="serviceAccount:${DEPLOY_SA}" --role=roles/iam.serviceAccountUser
# The running server reads its secrets.
quiet gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor --condition=None
# Source deploys are built by Cloud Build with the project's default compute account.
quiet gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${PN}-compute@developer.gserviceaccount.com" --role=roles/cloudbuild.builds.builder --condition=None
echo "Done."

say "4/7 Secrets (random, created inside Secret Manager, never shown)"
for S in otms-jwt-access otms-jwt-refresh otms-jobs-token; do
  if quiet gcloud secrets describe "$S"; then echo "$S already exists – kept."
  else openssl rand -base64 48 | tr -d '\n' | gcloud secrets create "$S" --replication-policy=automatic --data-file=- >/dev/null; echo "$S created."; fi
done

say "5/7 Keyless sign-in for GitHub Actions (Workload Identity Federation)"
quiet gcloud iam workload-identity-pools describe "$POOL" --location=global || \
  gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub"
quiet gcloud iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL" || \
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
    --display-name="GitHub OIDC" --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition="assertion.repository=='${REPO}'"
quiet gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PN}/locations/global/workloadIdentityPools/${POOL}/attribute.repository/${REPO}"
echo "Done (only the ${REPO} repository can use it)."

say "6/7 Budget alert (₹${BUDGET_INR} a month, e-mails at 50%, 90%, 100%)"
if gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" --format='value(displayName)' 2>/dev/null | grep -qx "OTMS Cloud Run"; then
  echo "Budget already exists – kept."
elif gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" --display-name="OTMS Cloud Run" \
      --budget-amount="${BUDGET_INR}INR" --filter-projects="projects/${PROJECT}" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 >/dev/null 2>&1; then
  echo "Budget created."
else
  echo "Could not create the budget here (the billing account may use another currency). Add one in Billing → Budgets & alerts."
fi

say "7/7 Values for GitHub (none of these is secret)"
cat <<EOF
OTMS_CLOUD_RUN_READY
GCP_WIF_PROVIDER=projects/${PN}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}
GCP_DEPLOY_SA=${DEPLOY_SA}
GCP_RUNTIME_SA=${RUNTIME_SA}
GCP_REGION=asia-south1
EOF
