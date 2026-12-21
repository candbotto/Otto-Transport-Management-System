# Otto Transport Management System (OTMS) V2

| Folder      | Purpose                                   | Hosting      |
|-------------|-------------------------------------------|--------------|
| `frontend/` | Web app — HTML, CSS, JavaScript            | Render (Static Site) |
| `backend/`  | REST API — Node.js, Express, Sheets API    | Render (Web Service) |
| `docs/`     | Architecture, sheet schema, runbook        | —            |

Database: Google Sheets, accessed **only** by the backend through a service account. See [`docs/sheet-schema.md`](docs/sheet-schema.md).

Secrets are never committed. See `backend/.env.example` for required variable names.
