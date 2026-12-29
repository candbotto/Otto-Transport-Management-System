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
const { logger, onProblem } = require('./utils/logger');
const { createHealth } = require('./services/health.service');
const { toIstIso, toIstDate } = require('./utils/dates');
const { google } = require('./platform/google-lite');
const { handleFetch } = require('./platform/express-lite');

const SMALL = ['vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs', 'users'];
const ARCHIVE_EVERY_MS = 3 * 60 * 60 * 1000;
const BIG = ['trips', 'cleaning', 'overtime', 'fuel', 'food', 'maintenance', 'fastag'];

function createWorkerServer(envSource, { makeClient, store = null, ai = null } = {}) {
  const config = loadEnv(envSource);
  const { spreadsheetId, authSpreadsheetId, reminderSheetId, archiveSheetId, clientEmail, privateKey } = config.sheets;
  const mk = makeClient || ((id) => createSheetsClient({ spreadsheetId: id, clientEmail, privateKey, google }));
  const client = mk(spreadsheetId);
  const authClient = mk(authSpreadsheetId);
  const reminderClient = reminderSheetId ? mk(reminderSheetId) : null;
  const archiveClient = archiveSheetId ? mk(archiveSheetId) : null;
  const db = createDb({ client, authClient, cacheTtlMs: config.cacheTtlMs, fastWrites: true });
  // System health (27 Dec 2026): every warning and error logged anywhere is counted; answers are timed.
  const health = createHealth({ store });
  onProblem((level, msg, meta) => health.record(level, msg, meta));
  const app = createApp({ config, db, logger, reminderClient, archiveClient, store, health, ai });
  logger.info('server.started', { platform: 'cloudflare', env: config.nodeEnv, serviceAccount: clientEmail });

  let warming = null;
  let freshAt = Date.now(); // when the kept copies were last read in full
  /** Loads the tabs every screen needs, then the dashboard (one at a time; all of them take well under 128 MB). */
  function warm() {
    if (!warming) {
      warming = (async () => {
        for (const e of [...SMALL, ...BIG]) {
          try { await db.repo(e).findAll(); } catch (err) { logger.warn('warmup.failed', { entity: e, message: err.message }); }
        }
        try { await app.locals.dashboardService.summary(); } catch (err) { logger.warn('warmup.failed', { entity: 'dashboard', message: err.message }); }
        freshAt = Date.now();
        logger.info('warmup.done', { platform: 'cloudflare' });
      })();
    }
    return warming;
  }

  /**
   * Called every few seconds by the server's timer (27 Dec 2026). Before the kept copies expire (cacheTtlMs, 30 min),
   * they are read again in the background, one tab at a time, so a person never waits for a reload from Google Sheets.
   */
  let refreshing = null;
  const KEEP = [...SMALL, ...BIG, 'sessions', 'credentials'];
  // SMS queue (29 Dec 2026): hand queued messages to the phone and check their status – every tick while busy, else
  // once a minute (so rows left after a restart are picked up).
  let smsAt = 0;
  function smsTick() {
    const sms = app.locals.sms;
    if (!sms || (!sms.busy() && Date.now() - smsAt < 60000)) return;
    smsAt = Date.now();
    sms.pump().catch((err) => logger.warn('sms.pump_failed', { message: err.message }));
  }
  function tick() {
    smsTick();
    const every = Math.max(60000, (config.cacheTtlMs || 1800000) - 5 * 60000);
    if (refreshing || Date.now() - freshAt < every) return refreshing;
    refreshing = (async () => {
      for (const e of KEEP) {
        try { await db.repo(e).reload(); } catch (err) { logger.warn('refresh.failed', { entity: e, message: err.message }); }
      }
      freshAt = Date.now();
      logger.info('refresh.done', { platform: 'cloudflare' });
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  /**
   * Scheduled work: Reminder-sheet sync once a day after 6 AM IST (until it succeeds), and the archive check every
   * 3 hours. `state` is kept by the caller (Durable Object storage), so a restart of the object does not repeat them.
   */
  async function jobs(now = new Date(), state = {}) {
    const out = {};
    const next = { ...state };
    const today = toIstDate(now);
    const hour = Number(toIstIso(now).slice(11, 13));
    if (reminderClient && hour >= 6 && next.syncDate !== today) {
      out.reminderSync = await app.locals.documentSync.run({ trigger: 'schedule' }).then((r) => r.ok).catch(() => false);
      if (out.reminderSync) next.syncDate = today;
    }
    // Daily health check from 09:00 IST (27 Dec 2026): "all OK" or the problems, shown on the Storage page.
    if (hour >= 9 && next.healthDate !== today) {
      const last = app.locals.backup && app.locals.backup.enabled ? (await app.locals.backup.list())[0] : null;
      out.health = await health.check({ lastBackupAt: last ? last.at : null }).then((d) => (d.ok ? 'all OK' : d.issues.join('; '))).catch((err) => err.message);
      next.healthDate = today;
    }
    // The 10 am pending-work mail is sent by the owner's Google Apps Script (28 Dec 2026), not by this job.
    // Daily backup from 23:00 IST (27 Dec 2026), once a day.
    if (app.locals.backup && app.locals.backup.enabled && hour >= 23 && next.backupDate !== today) {
      out.backup = await app.locals.backup.run({ trigger: 'schedule' }).then((m) => `${m.tabs} tabs, ${m.rows} rows`).catch((err) => { logger.error('backup.failed', { error: err }); return `failed: ${err.message}`; });
      if (!String(out.backup).startsWith('failed')) next.backupDate = today;
    }
    if (archiveClient && !(next.archiveAt > now.getTime() - ARCHIVE_EVERY_MS)) {
      out.archive = await app.locals.archive.autoRun().then((r) => (r ? r.moved : 0)).catch((err) => err.message);
      next.archiveAt = now.getTime();
    }
    return { ...out, state: next };
  }

  return {
    app, config, db, warm, jobs, tick,
    busy: () => Boolean(app.locals.sms && app.locals.sms.busy()), // keeps the timer running at night while SMS are going out
    fetch: (request) => handleFetch(app, request, { ip: request.headers.get('cf-connecting-ip') || '' }),
  };
}

module.exports = { createWorkerServer };
