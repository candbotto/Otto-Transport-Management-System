```
otms/
├── .github/workflows/
│   ├── deploy-frontend.yml      # publish frontend/ to GitHub Pages
│   └── ci.yml                   # lint + tests on every pull request
├── frontend/
│   ├── index.html               # login page
│   ├── app.html                 # application shell (sidebar, header, content area)
│   ├── assets/
│   │   ├── css/                 # base.css, layout.css, components.css, print.css
│   │   ├── img/                 # logos, icons
│   │   └── vendor/              # pinned third-party libraries (chart library)
│   ├── js/
│   │   ├── config.js            # API base URL per environment (no secrets)
│   │   ├── core/                # api-client.js, auth.js, router.js, store.js, permissions.js
│   │   ├── components/          # data-table.js, form.js, modal.js, toast.js, filters.js, file-upload.js
│   │   ├── utils/               # format.js (INR, dates in IST), validators.js, export.js
│   │   └── modules/             # one folder per business module
│   │       ├── dashboard/       # dashboard.view.js, dashboard.service.js
│   │       ├── vehicles/        # list, form and detail views
│   │       ├── drivers/  routes/  vendors/  trips/  fuel/  maintenance/
│   │       ├── fastag/  food/  inventory/  cleaning/  preventive/  overtime/
│   │       └── users/  approvals/  audit/  reports/
│   └── 404.html
├── backend/
│   ├── package.json
│   ├── .env.example             # variable names only, never values
│   ├── src/
│   │   ├── server.js            # starts the HTTP server
│   │   ├── app.js               # Express app, middleware order, route mounting
│   │   ├── config/              # env.js (validated env vars), roles.js, sheets.map.js (tab + header map)
│   │   ├── middleware/          # authenticate, authorize, validate, rateLimit, errorHandler, requestId
│   │   ├── db/
│   │   │   ├── sheetsClient.js  # service-account auth, retry with backoff
│   │   │   ├── repository.js    # generic find / insert / update / softDelete by ID
│   │   │   ├── cache.js         # in-memory cache with invalidation on write
│   │   │   ├── lock.js          # per-tab write queue to prevent races
│   │   │   └── idGenerator.js   # VEH-0001 style IDs from the Counters tab
│   │   ├── modules/             # one folder per business module
│   │   │   └── trips/           # trips.routes.js, trips.controller.js, trips.service.js, trips.schema.js
│   │   ├── services/            # audit.service.js, approval.service.js, report.service.js
│   │   └── utils/               # dates (IST), money, errors, logger
│   ├── scripts/                 # one-off jobs: data cleanup, ID backfill, admin seed
│   └── tests/                   # unit tests per module + API tests against a test sheet
├── docs/                        # API reference, sheet schema, runbook
└── README.md
```

     
