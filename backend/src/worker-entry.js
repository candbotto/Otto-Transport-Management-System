'use strict';

/**
 * OTMS on Cloudflare (free plan): the same app (src/app.js), modules and Google Sheets as on Render, run inside one
 * Durable Object so it keeps its in-memory copy, locks and kept results between requests, like the single Render
 * server did. Differences are only at the edges:
 *   - Express, helmet, cors and the rate limiter are the small built-ins in src/platform (no npm packages there);
 *   - Google Sheets is reached with fetch() and a service-account JWT (src/platform/google-lite.js);
 *   - scheduled work (Reminder-sheet sync each morning, monthly archive check) runs from a Cron Trigger.
 */
const { loadEnv } = require('./config/env');
const { createSheetsClient } = require('./db/sheetsClient');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { logger } = require('./utils/logger');
const { toIstIso, toIstDate } = require('./utils/dates');
const { google } = require('./platform/google-lite');
const { handleFetch } = require('./platform/express-lite');

const SMALL = ['vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs', 'users'];
const BIG = ['trips', 'cleaning', 'overtime', 'fuel', 'food', 'maintenance', 'fastag'];

function createWorkerServer(envSource, { makeClient } = {}) {
  const config = loadEnv(envSource);
  const { spreadsheetId, authSpreadsheetId, reminderSheetId, archiveSheetId, clientEmail, privateKey } = config.sheets;
  const mk = makeClient || ((id) => createSheetsClient({ spreadsheetId: id, clientEmail, privateKey, google }));
  const client = mk(spreadsheetId);
  const authClient = mk(authSpreadsheetId);
  const reminderClient = reminderSheetId ? mk(reminderSheetId) : null;
  const archiveClient = archiveSheetId ? mk(archiveSheetId) : null;
  const db = createDb({ client, authClient, cacheTtlMs: config.cacheTtlMs });
  const app = createApp({ config, db, logger, reminderClient, archiveClient });
  logger.info('server.started', { platform: 'cloudflare', env: config.nodeEnv, serviceAccount: clientEmail });

  let warming = null;
  /** Loads the tabs every screen needs, then the dashboard (one at a time; all of them take well under 128 MB). */
  function warm() {
    if (!warming) {
      warming = (async () => {
        for (const e of [...SMALL, ...BIG]) {
          try { await db.repo(e).findAll(); } catch (err) { logger.warn('warmup.failed', { entity: e, message: err.message }); }
        }
        try { await app.locals.dashboardService.summary(); } catch (err) { logger.warn('warmup.failed', { entity: 'dashboard', message: err.message }); }
        logger.info('warmup.done', { platform: 'cloudflare' });
      })();
    }
    return warming;
  }

  /** Scheduled work: Reminder-sheet sync once a day after 6 AM IST (until it succeeds), and the archive check. */
  async function jobs(now = new Date()) {
    const out = {};
    const sync = app.locals.documentSync;
    const last = sync.status();
    const hour = Number(toIstIso(now).slice(11, 13));
    if (reminderClient && hour >= 6 && (!last || last.date !== toIstDate(now) || !last.ok)) {
      out.reminderSync = await sync.run({ trigger: 'schedule' }).then((r) => r.ok).catch(() => false);
    }
    if (archiveClient) out.archive = await app.locals.archive.autoRun().then((r) => (r ? r.moved : 0)).catch((err) => err.message);
    return out;
  }

  return {
    app, config, db, warm, jobs,
    fetch: (request) => handleFetch(app, request, { ip: request.headers.get('cf-connecting-ip') || '' }),
  };
}

module.exports = { createWorkerServer };
