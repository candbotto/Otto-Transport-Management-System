# OTMS Backend

Secure REST API for Otto Transport Management System V2.
Node.js 22 + Express, Google Sheets API (service account), hosted on Render.

## Layout

```
src/
  server.js             start-up: validate env → Sheets client → app → listen
  app.js                Express app and middleware order
  config/env.js         environment validation (refuses to start if invalid)
  config/sheets.map.js  every tab, its columns and ID format
  config/roles.js       roles and permissions
  auth/                 password hashing, tokens, cookies, Google ID-token check
  db/                   sheetsClient, repository, idGenerator, lock, cache, retry, sanitize
  services/             auth (login, sessions, passwords), audit log
  modules/users/        user administration
  middleware/           request ID, authenticate/authorize, errors
  routes/               health, auth, roles
scripts/
  check-sheets.js       read-only check of both spreadsheets' headers
  create-admin.js       creates the first Super Admin (interactive)
tests/                  node:test – no real data, no network
```

## Master-data API (Phase 3)

Same shape for each master: `/api/v1/vehicles`, `/drivers`, `/routes`, `/vendors`, `/fuel-cards`.

| Method | Path | Permission |
|---|---|---|
| GET | `/` (`?active=1` = active only) | `<module>:read` |
| GET | `/:id` | `<module>:read` |
| POST | `/` | `<module>:create` |
| PATCH | `/:id` with `expectedVersion` | `<module>:update` |
| DELETE | `/:id?expectedVersion=N` (soft delete) | `<module>:delete` |

Fields, rules and uniqueness are defined in `src/modules/masters/masters.config.js`.

## Run locally

```bash
cd backend
npm install
cp .env.example .env      # fill in values; .env is git-ignored
npm run check:sheets      # reads row 1 of each tab only
npm run dev               # http://localhost:3000/api/v1/health
npm test
```

Use the **OTMS TEST** spreadsheet for local work, never production.

## Render (web service)

| Setting | Value |
|---|---|
| Root directory | `backend` |
| Build command | `npm install` |
| Start command | `npm start` |
| Health check path | `/api/v1/health` |
| Instances | **1** (write lock and cache are in-memory) |
| Environment | variables from `.env.example`, entered in the Render dashboard |

Login setup (auth spreadsheet, secrets, Google Sign-In, first admin): see [`docs/auth-setup.md`](../docs/auth-setup.md).

## Security notes

- Secrets only in environment variables. Logs redact keys, tokens and passwords.
- All writes: per-tab lock, optimistic `Version` check, soft delete, audit entry.
- Formula text is stored as plain text.
