# OTMS against OWASP ASVS 4.0 Level 2

Checked on 30 Dec 2026 for the audit. Each line says what OTMS does and where the proof is: a test, a script or a setting. "Partly" and "Open" items are listed honestly, with what closes them. This is not a claim that OTMS is free of security bugs.

Proof tools in this repository:
- `backend/tests/` (run by CI on every change)
- `e2e/security-probe.js` (attack checks on the fake-data copy)
- `.github/workflows/live-check.yml` (safe read-only checks on the live site)
- `e2e/smoke.js`, `e2e/keyboard-check.js` and `e2e/conflict-check.js` (screen tests)

Status words: **Pass** = done and tested. **Partly** = done with a known gap. **Open** = not done yet. **N/A** = does not apply to OTMS.

## V1 Architecture

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 1.1 Secure design, documented | Pass | Architecture, data flow and trust boundaries described | `docs/architecture.md` |
| 1.2 Authentication architecture | Pass | One sign-in service; every API route goes through `requireUser` and then a role check | `backend/src/app.js`; probe: 215 protected routes answer 401 without sign-in |
| 1.4 Access control architecture | Pass | Permissions per role in one table; enforced on the server, not just hidden on screen | `authorize(...)` on routes; probe: every delete gives 403 for data entry |
| 1.6 Cryptographic architecture | Pass | Secrets only in Cloudflare and GitHub secrets; none in the frontend or the repository | Secret scan in the audit; `frontend/` holds no keys |
| 1.14 Configuration | Pass | Start-up refuses missing or unsafe settings (token times, secrets) | `backend/src/config/env.js` |

## V2 Authentication

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 2.1 Password rules | Pass | 10–128 characters with a letter and a digit; no forced resets | users service; tests |
| 2.2 Brute-force protection | Pass | Account locks after 5 wrong passwords; rate limit on `/api` | probe: lock-out after 5 |
| 2.4 Password storage | Pass | scrypt with a random salt per user; compared in constant time | `backend/src/auth/password.js` |
| 2.5 Recovery | Pass | No self-service reset; an admin sets a new temporary password, which must be changed at sign-in | users service |
| 2.7/2.8 Second factor for admins | Partly | Google-only sign-in for Super Admin and Admin is built (`ADMIN_GOOGLE_ONLY`) but switched off | **Open:** create the Google OAuth client ID, then switch it on (`docs/auth-setup.md`) |

## V3 Session management

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 3.2 Session binding | Pass | Signed access token (15 min) plus a refresh token in an HttpOnly, Secure cookie (7 days) | `backend/src/auth/` |
| 3.3 Sign-out and timeout | Pass | Refresh token rotates on use and is killed at sign-out | tests; probe |
| 3.4 Cookie flags | Pass | HttpOnly, Secure and SameSite cookie, sent to the API host only | `cookieOptions` |
| 3.5 Token checks | Pass | Forged, expired and tampered tokens refused; refresh needs the `X-Requested-With: OTMS` header (blocks cross-site use) | probe |

## V4 Access control

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 4.1 Server enforces access | Pass | Every route has a permission check; users cannot raise their own role | probe: no self-promotion to Super Admin |
| 4.2 Records and fields | Pass | System fields (IDs, Version, Entered_By, Is_Deleted) refused from the client; costs only for Super Admin and Admin in Reports | probe: system fields refused |
| 4.3 Admin functions | Pass | Users, storage, backups, locks and clean-up need admin permissions | smoke test per role |

## V5 Validation and encoding

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 5.1 Input validation | Pass | Each module validates types, ranges, dates, KM order, overlapping trips and repeated bills | backend tests |
| 5.2 Sanitisation | Pass | Sheet cells starting with `= + - @` get an apostrophe, so no formulas run in Google Sheets or Excel | `sanitizeCell`; tests |
| 5.3 Output encoding / XSS | Pass | The screens build every element with DOM calls; no `innerHTML` anywhere; strict CSP | CI module check; CSP in `index.html` |
| 5.5 Deserialisation | Pass | JSON only, with a 256 KB body limit | probe: 300 KB body gets 413 |

## V7 Errors and logging

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 7.1 No secrets in logs | Pass | Logs carry the request ID, user ID and message; passwords and tokens are never logged | logger |
| 7.2 Security events logged | Pass | Every change goes to the audit log (who, when, before and after); sign-in failures counted | Audit log screen |
| 7.4 Error handling | Pass | Users see plain messages; stack traces are never sent to the browser | error middleware; probe |

## V8 Data protection

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 8.1 Server-side protection | Pass | Google Sheets editors limited to the owner, the service account and one admin | Sheets sharing check (30 Dec) |
| 8.2 Client-side | Pass | No business data kept in browser storage after sign-out | frontend auth |
| 8.3 Sensitive data | Pass | Costs hidden from roles without access; salary data never in the repository | probe; repository scan |
| Backups | Partly | 30 nightly backups; backup → Excel → restore test gives identical cells | **Open:** first restore drill by people (`docs/backup-restore.md`) |

## V9 Communications

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 9.1 TLS everywhere | Pass | https only; http redirected (308); HSTS; TLS 1.1 refused | live check |
| 9.2 Server connections | Pass | Google APIs over TLS with a service account | `sheetsClient` |

## V10 Malicious code and V14 Configuration

| Item | Status | What OTMS does | Proof |
|---|---|---|---|
| 10.3 Code integrity | Pass | `develop` protected: pull request plus passing tests before any deploy | GitHub ruleset |
| 14.1 Build and deploy | Pass | Deploy only after backend tests, screen tests (on the minified site) and the dependency audit pass | `.github/workflows/ci.yml` |
| 14.2 Dependencies | Partly | CI fails on high or critical package warnings; 4 moderate warnings remain in build-only packages | **Open:** review when updates are released |
| 14.4 Security headers | Pass | CSP, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy and HSTS on the site and the API | live check |
| 14.5 CORS | Pass | Only the OTMS site's origin; unknown origins get no CORS headers | probe |
| Source code privacy | Open | The repository is public until about 2 Jan 2027 (no secrets in it) | **Open:** make it private; the site already runs from Cloudflare |

## N/A for OTMS

These parts of ASVS do not apply:
- **V6 (stored cryptography):** OTMS does not encrypt any data fields of its own.
- **V11 (business-logic abuse):** covered by the validation and approval rules in V5.
- **V12 (file uploads):** files are checked by their real content and size, and covered in the backend tests.
- **V13 (third-party API keys for users):** OTMS offers no API keys to users.

## Summary

- 36 items checked: 32 **Pass**, 3 **Partly**, 1 **Open** (the public repository).
- 2 of the items still to do need only an owner action: switching on admin Google sign-in (a Partly item), and making the repository private (the Open item).
