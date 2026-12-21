# OTMS Frontend

Web app for Otto Transport Management System V2.
Plain HTML, CSS and JavaScript (ES modules). No build step. C&B / Otto theme.

## Layout

```
index.html              single page: sign-in screen + app shell
404.html
assets/css/cb-theme.css C&B theme (do not edit; add rules to app.css)
assets/css/app.css      OTMS additions
assets/img/             OTTO and C&B logos
js/config.js            API address per host (no secrets)
js/app.js               start-up, sidebar, sign-in / sign-out
js/nav.js               menu and routes, each with a permission
js/core/                api client, session, router, DOM helpers
js/views/               dashboard, users, change password, holding page
```

## Security

- The access token lives **in memory only**. The refresh token is an HttpOnly cookie the page cannot read.
- One page for sign-in and the app, so the session survives navigation even where cross-site cookies are blocked.
- All text is inserted with `textContent` (never `innerHTML`), so server data cannot run as code.
- Content-Security-Policy in `index.html`: only this site, the OTMS API and Google Sign-In may load.
- Menus and buttons follow the user's permissions; the backend checks every request anyway.
- Sign-out in one tab signs out all tabs. Token refresh is coordinated between tabs.

## Run locally

```bash
cd frontend
python3 -m http.server 5500      # or any static server
# open http://localhost:5500  (expects the backend on http://localhost:3000)
```
Backend `.env` needs `CORS_ORIGINS=http://localhost:5500`.

## Render (static site)

| Setting | Value |
|---|---|
| Root directory | `frontend` |
| Build command | *(empty)* |
| Publish directory | `.` |

After both Render services exist:
1. Add the pair to `API_BY_HOST` in `js/config.js`, e.g. `'otms-frontend.onrender.com': 'https://otms-backend.onrender.com'`.
2. Set the backend's `CORS_ORIGINS` to the frontend address.
3. If using Google Sign-In, add the frontend address to the OAuth client's *Authorised JavaScript origins*.
