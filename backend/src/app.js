'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { googleRedirect, appUrl } = require('./routes/google-redirect');
const { rateLimit } = require('express-rate-limit');

const { requestId } = require('./middleware/requestId');
const { compressReplies } = require('./middleware/compress');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { authenticate, authorize } = require('./middleware/authenticate');
const { healthRoutes } = require('./routes/health.routes');
const { authRoutes } = require('./routes/auth.routes');
const { rolesRoutes } = require('./routes/roles.routes');
const { usersRoutes } = require('./modules/users/users.routes');
const { createAuthService } = require('./services/auth.service');
const { createUsersService } = require('./modules/users/users.service');
const { createGoogleVerifier } = require('./auth/google');
const { MASTERS } = require('./modules/masters/masters.config');
const { createMasterService } = require('./modules/masters/masters.service');
const { masterRoutes } = require('./modules/masters/masters.routes');
const { createTripsService } = require('./modules/trips/trips.service');
const { createTripImporter } = require('./modules/trips/trips.import');
const { tripsRoutes } = require('./modules/trips/trips.routes');
const { createFastagService } = require('./modules/fastag/fastag.service');
const { createFoodService } = require('./modules/food/food.service');
const { paymentsRoutes, signatoriesHandler } = require('./modules/payments/payments.routes');
const { createDutyService } = require('./modules/duties/duty.service');
const { createSmsService } = require('./modules/sms/sms.service');
const { smsRoutes } = require('./modules/sms/sms.routes');
const { createOpenSmsClient } = require('./services/opensms.client');
const { createTraccarSmsClient } = require('./services/traccar-sms.client');
const { dutyRoutes } = require('./modules/duties/duty.routes');
const { createCleaningService } = require('./modules/cleaning/cleaning.service');
const { cleaningRoutes } = require('./modules/cleaning/cleaning.routes');
const { createReportsService } = require('./modules/reports/reports.service');
const { createMisService } = require('./modules/reports/mis.service');
const { createTrackingService } = require('./modules/reports/tracking.service');
const { vehicleDriverHandler } = require('./modules/trips/vehicle-driver');
const { createDashboardService } = require('./modules/reports/dashboard.service');
const { createAssistantService } = require('./modules/assistant/assistant.service');
const { assistantRoutes } = require('./modules/assistant/assistant.routes');
const { reportsRoutes, dashboardRoutes, documentsRoutes } = require('./modules/reports/reports.routes');
const { createDocumentSync } = require('./modules/reports/documentSync.service');
const { createFuelService } = require('./modules/fuel/fuel.service');
const { createMaintenanceService } = require('./modules/maintenance/maintenance.service');
const { fastagRoutes, foodRoutes, fuelRoutes, maintenanceRoutes } = require('./modules/expenses/expense.routes');
const { createOvertimeService } = require('./modules/overtime/overtime.service');
const { createApprovalsService } = require('./modules/approvals/approvals.service');
const { createBillsService } = require('./modules/bills/bills.service');
const { billsRoutes } = require('./modules/bills/bills.routes');
const { createCleanupService } = require('./modules/cleanup/cleanup.service');
const { createDigestService } = require('./modules/digest/digest.service');
const { createDocStore } = require('./services/docstore.service');
const { createEntryDocsService } = require('./modules/entrydocs/entrydocs.service');
const { entryDocsRoutes } = require('./modules/entrydocs/entrydocs.routes');
const { ENTRY_DOCS } = require('./config/documents');
const { hasPermission } = require('./config/roles');
const { cleanupRoutes } = require('./modules/cleanup/cleanup.routes');
const { createAuditViewer } = require('./modules/audit/audit.viewer');
const { overtimeRoutes, approvalsRoutes, auditRoutes } = require('./modules/overtime/overtime.routes');
const { logger: defaultLogger } = require('./utils/logger');
const { rememberMethods } = require('./db/remember');
const { createArchiveService } = require('./modules/storage/archive.service');
const { createStorageService } = require('./modules/storage/storage.service');
const { storageRoutes } = require('./modules/storage/storage.routes');
const { createBackupService } = require('./modules/storage/backup.service');
const { ARCHIVED } = require('./modules/storage/archive.service');
const { createCombinedDb } = require('./db/combined');
const { createDb } = require('./db');
const { toIstDate } = require('./utils/dates');
const { anyDate } = require('./modules/expenses/expense.common');

/**
 * Builds the Express app. Middleware order matters:
 *   request ID → security headers → CORS → rate limit → body parser → routes → 404 → errors
 *
 * `db` is passed in (not created here) so tests can supply a fake.
 */
function createApp({
  config, db, logger = defaultLogger, googleVerify, passwordParams, clock, reminderClient = null, archiveClient = null, store = null, health = null, drive: driveOverride = null,
  smsClient = null, ai = null,
}) {
  const verify = googleVerify !== undefined ? googleVerify : createGoogleVerifier({
    clientId: config.auth.googleClientId, allowedDomains: config.auth.googleAllowedDomains,
  });
  const authService = createAuthService({ db, config, googleVerify: verify, logger, passwordParams, clock });
  const usersService = createUsersService({ db, authService, clock });
  const requireUser = authenticate({ authService });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render puts one proxy in front of the app
  app.locals.db = db;
  // System health (27 Dec 2026): how long each answer took (Cloudflare only; see services/health.service.js).
  if (health) {
    app.locals.health = health;
    app.use((req, res, next) => { const t = Date.now(); res.on('finish', () => health.request(Date.now() - t, res.statusCode, req.method, req.originalUrl || req.url)); next(); });
  }

  app.use(requestId());
  app.use(compressReplies());
  app.use(helmet());

  // Google sign-in by redirect (phones, 30 Dec 2026): Google posts the form from accounts.google.com, so this one
  // route sits before the CORS check. It only accepts a Google ID token carrying a fresh OTMS nonce.
  app.post('/api/v1/auth/google/redirect', rateLimit({
    windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(303).set('Location', `${appUrl(config)}/?gerr=busy#/`).end(),
  }), googleRedirect({ authService, config }));

  const allowed = new Set(config.corsOrigins);
  app.use(cors({
    origin(origin, cb) {
      // No Origin header = server-to-server or health checks; allowed.
      if (!origin || allowed.has(origin)) return cb(null, true);
      return cb(Object.assign(new Error('Origin not allowed'), { code: 'CORS_REJECTED' }));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Requested-With'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  }));

  app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait and try again.', requestId: req.id },
    }),
  }));

  // Imports send whole statement files as rows; everything else stays small.
  app.use(['/api/v1/fastag/import', '/api/v1/food/import', '/api/v1/trips/import-file', '/api/v1/fuel/import-file'], express.json({ limit: '12mb' }));
  app.use('/api/v1/bills', express.json({ limit: '15mb' }));
  app.use('/api/v1/sms/employees/import', express.json({ limit: '3mb' })); // employee list file (up to 5,000 rows)
  app.use('/api/v1/entry-docs', express.json({ limit: '15mb' })); // entry documents (photos / PDFs up to 10 MB, base64) // bill documents (photos / PDFs up to 10 MB, sent as base64)
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/v1/health', healthRoutes());
  app.use('/api/v1/auth', authRoutes({ authService, config }));
  app.use('/api/v1/roles', requireUser, rolesRoutes());
  app.use('/api/v1/users', requireUser, usersRoutes({ usersService, authService }));
  // Master data (Phase 3): /api/v1/vehicles, /drivers, /routes, /vendors, /fuel-cards.
  for (const key of Object.keys(MASTERS)) {
    const service = createMasterService({ db, key, clock });
    app.use(`/api/v1/${service.def.path}`, requireUser, masterRoutes(service));
  }
  // Transactions (Phase 4).
  const tripsService = createTripsService({ db, clock });
  const importer = createTripImporter({ db, clock, logger });
  app.locals.tripImporter = importer;
  app.use('/api/v1/trips', requireUser, tripsRoutes({ tripsService, importer }));
  const fastagService = createFastagService({ db, clock });
  const foodService = createFoodService({ db, clock });
  const cleaningService = createCleaningService({ db, clock });
  const fuelService = createFuelService({ db, clock, logger });
  const maintenanceService = createMaintenanceService({ db, clock, logger });
  Object.assign(app.locals, { cleaningService, fastagService, foodService, fuelService, maintenanceService });
  // ---------------------------------------------------------------- entry documents (28 Dec 2026)
  // Files are kept inside OTMS (Cloudflare storage). Maintenance, Overtime, Cleaning and Food entries need their
  // documents attached in the form: the new-entry routes below check the `documents` list first and link the files
  // to the saved entries afterwards. Files added while editing go through POST /api/v1/entry-docs/link.
  const files = driveOverride || createDocStore({ store, clock: clock || (() => new Date()) });
  app.locals.docs = files;
  const entryDocs = createEntryDocsService({ db, files, clock: clock || (() => new Date()) });
  app.locals.entryDocs = entryDocs;
  const docsGuard = (module, { required = true, ids = (d) => [d] } = {}) => (req, res, next) => {
    if (!ENTRY_DOCS[module]) { next(); return; }
    // No create right → let the module's own route answer 403 (not a "documents missing" message).
    if (!hasPermission(req.user.role, `${module}:create`)) { next(); return; }
    const documents = req.body && req.body.documents;
    if (req.body && typeof req.body === 'object') delete req.body.documents;
    try { if (required) entryDocs.check(module, documents); } catch (err) { next(err); return; }
    if (!Array.isArray(documents) || !documents.length) { next(); return; }
    const send = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 300 || !body || !body.data) return send(body);
      const spec = ENTRY_DOCS[module];
      const saved = ids(body.data).filter(Boolean).map((r) => (typeof r === 'string' ? { id: r, date: body.data[spec.date] || body.data.date } : { id: r[spec.id], date: r[spec.date] }));
      entryDocs.link(module, saved, documents, { userId: req.user.id, requestId: req.id })
        .catch((err) => logger.error('entry_docs.link_failed', { error: err, module }))
        .then(() => send(body));
      return res;
    };
    next();
  };
  for (const m of ['maintenance', 'overtime', 'cleaning', 'food']) app.post(`/api/v1/${m}`, requireUser, docsGuard(m));
  app.post('/api/v1/cleaning/day', requireUser, docsGuard('cleaning', { ids: (d) => d.ids || [] }));
  app.use('/api/v1/entry-docs', requireUser, entryDocsRoutes({ service: entryDocs }));

  app.use('/api/v1/maintenance', requireUser, maintenanceRoutes({ service: maintenanceService }));
  app.use('/api/v1/fuel', requireUser, fuelRoutes({ service: fuelService }));
  app.use('/api/v1/fastag', requireUser, fastagRoutes({ service: fastagService }));
  app.use('/api/v1/cleanup', requireUser, cleanupRoutes({ service: createCleanupService({ db }) }));
  app.use('/api/v1/payments', requireUser, paymentsRoutes({ db, clock }));
  app.get('/api/v1/signatories', requireUser, signatoriesHandler({ db }));
  app.get('/api/v1/vehicle-driver', requireUser, vehicleDriverHandler({ db, clock }));
  app.use('/api/v1/duty-plan', requireUser, dutyRoutes({ service: createDutyService({ db, clock }) }));
  // SMS (29 Dec 2026): bus breakdown / alternate bus messages through the OpenSMS gateway (key: Cloudflare secret OPENSMS_API_KEY).
  const smsCfg = config.sms || {};
  const gateway = smsClient || (smsCfg.provider === 'traccar' ? createTraccarSmsClient({ token: smsCfg.apiKey }) : createOpenSmsClient({ apiKey: smsCfg.apiKey }));
  const sms = createSmsService({ db, client: gateway, clock: clock || (() => new Date()), logger, keyShape: smsCfg.keyShape || null });
  app.locals.sms = sms;
  app.use('/api/v1/sms', requireUser, smsRoutes({ service: sms }));
  app.use('/api/v1/food', requireUser, foodRoutes({ service: foodService }));
  app.use('/api/v1/cleaning', requireUser, cleaningRoutes({ service: cleaningService }));
  // Refresh button (every screen): drop the server's short-lived copies of the sheet tabs so the next reads
  // come straight from Google Sheets – e.g. after someone typed into the sheet directly. At most once every
  // 15 seconds, to stay inside Google's read quota.
  let lastRefresh = 0;
  app.post('/api/v1/refresh', requireUser, (req, res) => {
    const now = Date.now();
    const done = now - lastRefresh >= 15000;
    if (done) { lastRefresh = now; if (db.cache && db.cache.clear) db.cache.clear(); }
    res.json({ data: { refreshed: done, nextInSeconds: done ? 15 : Math.ceil((15000 - (now - lastRefresh)) / 1000) } });
  });

  const overtimeService = createOvertimeService({ db, clock });
  app.locals.overtimeService = overtimeService;
  app.use('/api/v1/overtime', requireUser, overtimeRoutes({ service: overtimeService }));
  app.use('/api/v1/approvals', requireUser, approvalsRoutes({ service: createApprovalsService({ db, clock, logger }) }));
  const sheetsCfg = config.sheets || {};
  // Sender of OTMS mails and owner of saved documents: MAIL_FROM, else App_Settings "mailFrom" (28 Dec 2026).
  const sender = async () => {
    if (config.mail && config.mail.from) return config.mail.from;
    const rows = await db.repo('settings').findAll().catch(() => []);
    const r = rows.find((x) => String(x.Setting_Key).trim() === 'mailFrom' && !['true', 'TRUE'].includes(String(x.Is_Deleted)));
    return r ? String(r.Setting_Value || '').trim() || null : null;
  };
  const billsService = createBillsService({ db, cleaning: cleaningService, clock, logger, drive: files, entryDocs });
  app.use('/api/v1/bills', requireUser, billsRoutes({ service: billsService }));
  // Pending-work mail at 10:00 IST (27 Dec 2026), sent as MAIL_FROM through Gmail.
  app.locals.digest = createDigestService({ db, bills: billsService, store, clock: clock || (() => new Date()), logger });
  app.use('/api/v1/audit', requireUser, auditRoutes({ service: createAuditViewer({ db }) }));
  // Speed: lists, the dashboard and reports reuse their last answer until the data changes (same answer, no
  // recalculation over every row). Same figures as before – only kept, never altered.
  const keepCtx = { cache: db.cache, results: db.results, clock: clock || (() => new Date()) };
  rememberMethods(keepCtx, tripsService, 'trips', ['list']);
  rememberMethods(keepCtx, fuelService, 'fuel', ['list']);
  rememberMethods(keepCtx, maintenanceService, 'maintenance', ['list']);
  rememberMethods(keepCtx, fastagService, 'fastag', ['list']);
  rememberMethods(keepCtx, foodService, 'food', ['list']);
  rememberMethods(keepCtx, cleaningService, 'cleaning', ['list', 'summary']);
  rememberMethods(keepCtx, overtimeService, 'overtime', ['list', 'report']);
  const services = { trips: tripsService, fuel: fuelService, maintenance: maintenanceService, fastag: fastagService, food: foodService };
  const reportsService = rememberMethods(keepCtx, createReportsService({ db, services, clock }), 'reports', ['vehicleCosts', 'moduleTotals']);
  const dashboardService = rememberMethods(keepCtx, createDashboardService({ db, services, clock }), 'dashboard', ['summary']);
  const misService = rememberMethods(keepCtx, createMisService({ db, overtime: overtimeService, clock }), 'mis', ['summary', 'alerts', 'vehicleEntries', 'drivers', 'tyres', 'compliance', 'pack']);
  // 29 Dec 2026: Entry tracking – entries per vehicle with their latest approval status (main sheet; archive below).
  const trackingService = rememberMethods(keepCtx, createTrackingService({ db, clock }), 'tracking', ['summary', 'vehicle']);
  app.use('/api/v1/reports', requireUser, reportsRoutes({ service: reportsService, mis: misService, tracking: trackingService }));
  app.use('/api/v1/dashboard', requireUser, dashboardRoutes({ service: dashboardService }));
  app.locals.dashboardService = dashboardService;
  // Ask OTMS (29 Dec 2026): read-only help bot – Workers AI only sorts the question; figures come from the services above.
  const assistant = createAssistantService({ db, services, reports: reportsService, dashboard: dashboardService, clock: clock || (() => new Date()), ai, model: config.assistantModel || undefined, logger });
  app.use('/api/v1/assistant', requireUser, assistantRoutes({ service: assistant }));
  // Storage and archive (C&B only): sheet sizes; rows older than 5 months move to the archive spreadsheet.
  const now = clock || (() => new Date());
  const archiveTtl = config.archiveCacheTtlMs === undefined ? db.cache.ttlMs : config.archiveCacheTtlMs;
  const archiveDb = archiveClient ? createDb({ client: archiveClient, cacheTtlMs: archiveTtl, clock }) : null;
  let combined = null;
  const archive = createArchiveService({
    db, archiveClient, clock: now, logger,
    onFinished: () => { if (archiveDb) archiveDb.cache.clear(); if (combined) { combined.results.clear(); combined.forgetMissing(); } },
  });
  if (archiveDb) {
    // Reports for any year: when the period starts before the kept 5 months (or "All dates"), the report reads
    // the main sheet and the archive together. Daily entry, Expenses and the Dashboard stay on the main sheet.
    combined = createCombinedDb({ main: db, archive: archiveDb, archived: Object.keys(ARCHIVED), cacheTtlMs: archiveTtl });
    const allCtx = { cache: combined.cache, results: combined.results, clock: now };
    const all = {
      trips: createTripsService({ db: combined, clock }), fuel: createFuelService({ db: combined, clock, logger }),
      maintenance: createMaintenanceService({ db: combined, clock, logger }), fastag: createFastagService({ db: combined, clock }),
      food: createFoodService({ db: combined, clock }),
    };
    for (const [k, svc] of Object.entries(all)) rememberMethods(allCtx, svc, `all.${k}`, ['list']);
    const allReports = rememberMethods(allCtx, createReportsService({ db: combined, services: all, clock }), 'all.reports', ['vehicleCosts', 'moduleTotals']);
    const allOvertime = rememberMethods(allCtx, createOvertimeService({ db: combined, clock }), 'all.overtime', ['report']);
    const allCleaning = rememberMethods(allCtx, createCleaningService({ db: combined, clock }), 'all.cleaning', ['summary', 'months']);
    const keptFrom = () => archive.cutoffFor(toIstDate(now()));
    const needsArchive = (q) => { const from = anyDate((q || {}).from); return !from || from < keptFrom(); };
    const main = { vc: reportsService.vehicleCosts, mt: reportsService.moduleTotals, ot: overtimeService.report, cs: cleaningService.summary };
    reportsService.vehicleCosts = (q) => (needsArchive(q) ? allReports.vehicleCosts(q) : main.vc(q));
    reportsService.moduleTotals = (m, q) => (needsArchive(q) ? allReports.moduleTotals(m, q) : main.mt(m, q));
    const allMis = rememberMethods(allCtx, createMisService({ db: combined, overtime: allOvertime, clock }), 'all.mis', ['summary']);
    const mainMis = misService.summary;
    misService.summary = (q) => (needsArchive(q) ? allMis.summary(q) : mainMis(q));
    // MIS pack: the quarter before can reach 6 months back – read the archive when that is older than the main sheet.
    const allPack = rememberMethods(allCtx, createMisService({ db: combined, overtime: allOvertime, clock }), 'all.mispack', ['pack']);
    const mainPack = misService.pack;
    misService.pack = (q) => {
      // Last month of the pack: the chosen "to" date, else ?month=, else this month. (now(), not clock(): clock is only set in tests.)
      const to = anyDate((q || {}).to);
      const m = to ? to.slice(0, 7) : /^\d{4}-\d{2}$/.test(String((q || {}).month || '')) ? q.month : toIstDate(now()).slice(0, 7);
      const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 7, 1)).toISOString().slice(0, 10);
      const from = anyDate((q || {}).from);
      return needsArchive({ from: from && from < d ? from : d }) ? allPack.pack(q) : mainPack(q);
    };
    const allTracking = rememberMethods(allCtx, createTrackingService({ db: combined, clock }), 'all.tracking', ['summary', 'vehicle']);
    const mainTracking = { s: trackingService.summary, v: trackingService.vehicle };
    trackingService.summary = (q) => (needsArchive(q) ? allTracking.summary(q) : mainTracking.s(q));
    trackingService.vehicle = (q) => (needsArchive(q) ? allTracking.vehicle(q) : mainTracking.v(q));
    const mainStatus = trackingService.entryStatus;
    trackingService.entryStatus = (q) => (needsArchive(q) ? allTracking.entryStatus(q) : mainStatus(q));
    overtimeService.report = (q) => (needsArchive(q) ? allOvertime.report(q) : main.ot.call(overtimeService, q));
    cleaningService.summary = (month) => (`${month}-01` < keptFrom() ? allCleaning.summary(month) : main.cs.call(cleaningService, month));
    cleaningService.months = () => allCleaning.months();
    // Refresh clears the archive copy too.
    const clearMain = db.cache.clear;
    db.cache.clear = () => { clearMain(); archiveDb.cache.clear(); combined.results.clear(); };
  }
  app.locals.archive = archive;
  // Daily backup (27 Dec 2026) – needs the server's own storage (Cloudflare Durable Object).
  const backup = createBackupService({ client: db.client, store, clock, logger });
  app.locals.backup = backup;
  app.use('/api/v1/storage', requireUser, storageRoutes({ service: createStorageService({ db, archiveClient, archive }), archive, backup }));
  const documentSync = createDocumentSync({ db, source: reminderClient, clock: clock || (() => new Date()), logger });
  app.locals.documentSync = documentSync;
  app.use('/api/v1/documents', requireUser, documentsRoutes({ service: documentSync }));
  // GET /api/v1/system/health – C&B only (storage:read): errors and speed of the last 24 hours, last backup / archive.
  app.get('/api/v1/system/health', requireUser, authorize('storage:read'), async (req, res) => {
    const base = health ? await health.summary() : { since: null, last24: null, recent: [], daily: null };
    const backups = app.locals.backup && app.locals.backup.enabled ? await app.locals.backup.list() : [];
    const docs = app.locals.docs && app.locals.docs.usage ? await app.locals.docs.usage().catch(() => null) : null;
    res.json({ data: { ...base, enabled: Boolean(health), backup: backups[0] || null, archive: archive.status().lastRun || null, docs } });
  });

  // Pending-work mail – C&B only: preview who gets what today; send now (test mode: all to the test address).
  app.get('/api/v1/system/digest', requireUser, authorize('storage:read'), async (req, res) => { res.json({ data: await app.locals.digest.preview() }); });
  app.get('/api/v1/system/digest/last', requireUser, authorize('storage:read'), async (req, res) => { res.json({ data: await app.locals.digest.lastSent() }); });

  // The 10 am mail is sent by a Google Apps Script in the sender's account (28 Dec 2026). It reads today's mails here
  // and reports back. Protected by the private key DIGEST_KEY (a Cloudflare secret the owner sets; header X-OTMS-Key).
  const scriptKeyOk = (req) => {
    const want = String((config.mail && config.mail.scriptKey) || '');
    const got = String(req.headers['x-otms-key'] || '');
    if (want.length < 16 || got.length !== want.length) return false;
    let diff = 0;
    for (let i = 0; i < want.length; i += 1) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
    return diff === 0;
  };
  app.get('/api/v1/system/digest/outbox', async (req, res) => {
    if (!scriptKeyOk(req)) { res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Wrong or missing key' } }); return; }
    res.json({ data: await app.locals.digest.outbox() });
  });
  app.post('/api/v1/system/digest/outbox/sent', async (req, res) => {
    if (!scriptKeyOk(req)) { res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Wrong or missing key' } }); return; }
    res.json({ data: await app.locals.digest.reportSent(req.body || {}) });
  });

  app.use(notFound());
  app.use(errorHandler({ logger }));
  return app;
}

module.exports = { createApp };
