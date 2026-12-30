# OTMS V2 – Login and roles setup

Two ways to sign in, both checked by the backend:

| Method | Who | How |
|---|---|---|
| Username/email + password | Everyone with a password set | Password stored only as a scrypt hash in the **OTMS Auth** spreadsheet |
| Google Sign-In | Users whose `Email` in `User_Master` matches their Google account | Google verifies the person; OTMS checks the email is an **active** user. It never creates accounts |

## 1. Create the "OTMS Auth" spreadsheet

1. Create a new, empty Google spreadsheet named **OTMS Auth** (one for test, one for production).
2. Share it with the **service account email only**, as Editor. Do not share it with people, including admins.
3. Add two tabs. Row 1 must be **exactly** (copy and paste each line, it is comma-separated; use *Data → Split text to columns*):

**Credentials**
```
User_ID,Password_Hash,Password_Updated_At,Must_Change_Password,Failed_Attempts,Locked_Until,Last_Login_At,Created_At,Created_By,Updated_At,Updated_By,Is_Deleted,Version
```

**Sessions**
```
Session_ID,User_ID,Token_Hash,Previous_Token_Hash,Rotated_At,Expires_At,Revoked_At,Revoke_Reason,Auth_Method,User_Agent,IP_Address,Created_At,Created_By,Updated_At,Updated_By,Is_Deleted,Version
```

4. Put its ID (from the URL) in `AUTH_SPREADSHEET_ID`.

## 2. Main spreadsheet: User_Master

`User_Master` keeps the profile and role (no passwords). It needs the six system columns at the end, like every writable tab:
`Created_At, Created_By, Updated_At, Updated_By, Is_Deleted, Version`.

`Role` must be one of the codes below. `Status` is `Active` or `Inactive`.

## 3. Secrets (Render → Environment)

| Variable | Value |
|---|---|
| `JWT_ACCESS_SECRET` | random string, ≥32 chars |
| `JWT_REFRESH_SECRET` | a **different** random string, ≥32 chars |

Generate each one on your own computer:
```
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```
Paste directly into Render. Never into chat, email, the repo or a spreadsheet.
Changing either secret signs everyone out.

## 4. Google Sign-In (optional)

1. Google Cloud Console → the same project as the service account → **APIs & Services → OAuth consent screen**: set app name "OTMS", user type *Internal* if you use Google Workspace (only your organisation can sign in), otherwise *External*.
2. **Credentials → Create credentials → OAuth client ID → Web application**.
3. **Authorised JavaScript origins**: the frontend address, `https://otms-web.candb-otms.workers.dev` (and `http://localhost:5500` for local testing).
4. Copy the **Client ID** (ends with `.apps.googleusercontent.com`) into `GOOGLE_OAUTH_CLIENT_ID` (production: set in `.github/workflows/cloudflare.yml`, 30 Dec 2026). No client secret is needed.
5. Optional: `GOOGLE_ALLOWED_DOMAINS=yourcompany.com` to refuse all other Google accounts.

## 5. First Super Admin

After both spreadsheets pass `npm run check:sheets`:
```
cd backend
npm run create-admin
```
It asks for username, name, email and password (typed hidden). It refuses to run if an active Super Admin already exists. Every other user is added from the app.

## Roles

Defined in `backend/src/config/roles.js`.

| Code | Name | Can do |
|---|---|---|
| `SUPER_ADMIN` | Super Admin | Everything, including users |
| `MANAGER` | Transport Manager | All transport data (incl. delete), approvals, reports, read users and audit |
| `SUPERVISOR` | Supervisor / Approver | Read masters; create/edit transactions; approve; reports |
| `OPERATOR` | Data Entry Operator | Read masters; create/edit transactions; read reports. No delete, no approve |
| `VIEWER` | Viewer / Accounts | Read everything operational; export reports |

## Security behaviour

- Access token: 15 minutes, kept in browser memory only.
- Refresh token: HttpOnly cookie, rotated on every use, 7-day absolute limit. Re-using an old token signs that session out (theft detection).
- 5 wrong passwords lock the account for 15 minutes. Sign-in endpoints are rate-limited per IP.
- Temporary passwords (set by an admin) must be changed before anything else works.
- Changing a password, an admin reset, or deactivating a user ends their other sessions.
- Deactivation and role changes take effect within about 30 seconds.
- At least one active Super Admin must always remain; admins cannot demote or deactivate themselves.
- Every sign-in, failure, lockout, logout, password change and reset is written to `Audit_Log`.

## API

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/auth/config` | public – is Google sign-in on |
| POST | `/api/v1/auth/login` | public – `{ username, password }` |
| POST | `/api/v1/auth/google` | public – `{ credential }` (Google ID token) |
| POST | `/api/v1/auth/refresh` | cookie + header `X-Requested-With: OTMS` |
| POST | `/api/v1/auth/logout` | cookie + header `X-Requested-With: OTMS` |
| GET | `/api/v1/auth/me` | signed in |
| POST | `/api/v1/auth/change-password` | signed in – `{ currentPassword, newPassword }` |
| GET | `/api/v1/roles` | signed in |
| GET | `/api/v1/users` | `users:read` |
| POST | `/api/v1/users` | `users:manage` – `{ username, displayName, role, email?, notes?, status?, temporaryPassword? }` |
| PATCH | `/api/v1/users/:id` | `users:manage` – `{ expectedVersion, displayName?, role?, status?, email?, notes? }` |
| POST | `/api/v1/users/:id/password` | `users:manage` – `{ temporaryPassword }` |

## Note on cookies without a custom domain

The frontend and API are on different `onrender.com` sites, so the refresh cookie is a cross-site cookie. Browsers that block those (e.g. Safari) will ask users to sign in again after a page reload. A custom domain (e.g. `otms.yourcompany.com` and `api.otms.yourcompany.com`) removes this; then set `COOKIE_SAME_SITE=lax`.
