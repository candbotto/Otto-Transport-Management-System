'use strict';

const { loadEnv } = require('./config/env');
const { createSheetsClient } = require('./db/sheetsClient');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { logger } = require('./utils/logger');
const { runStartupImport, createDriveReader } = require('./jobs/startupImport');

// Big tabs are pre-loaded at start only while the server's memory use (heap) is below this.
const WARMUP_HEAP_LIMIT_MB = 220;

function main() {
  let config;
  try {
    config = loadEnv();
  } catch (err) {
    // Variable names only — never values.
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }

  const { spreadsheetId, authSpreadsheetId, reminderSheetId, clientEmail, privateKey, runtimeIdentity } = config.sheets;
  const client = createSheetsClient({ spreadsheetId, clientEmail, privateKey, runtimeIdentity });
  const authClient = createSheetsClient({ spreadsheetId: authSpreadsheetId, clientEmail, privateKey, runtimeIdentity });
  // Read-only use: document / licence expiry dates from the Otto Reminder Sheet.
  const reminderClient = reminderSheetId ? createSheetsClient({ spreadsheetId: reminderSheetId, clientEmail, privateKey, runtimeIdentity }) : null;
  // Archive spreadsheet: rows older than the kept 5 months (optional until it is set up).
  const archiveClient = config.sheets.archiveSheetId ? createSheetsClient({ spreadsheetId: config.sheets.archiveSheetId, clientEmail, privateKey, runtimeIdentity }) : null;
  const db = createDb({ client, authClient, cacheTtlMs: config.cacheTtlMs });
  const app = createApp({ config, db, logger, reminderClient, archiveClient });

  const server = app.listen(config.port, () => {
    // The service-account address is not secret; logging it shows which
    // account the spreadsheets must be shared with. The key is never logged.
    logger.info('server.started', { port: config.port, env: config.nodeEnv, serviceAccount: clientEmail });
    if (reminderClient) app.locals.documentSync.startSchedule();
    // Load the small lists every form needs right away, so the first screens after a wake-up do not wait.
    // Then the big tabs (most used first) and the dashboard, one at a time and only while memory allows:
    // repeated texts are stored once, so all of them normally fit in the 512 MB server.
    (async () => {
      for (const entity of ['vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs', 'users']) {
        try { await db.repo(entity).findAll(); } catch (err) { logger.warn('warmup.failed', { entity, message: err.message }); }
      }
      const loaded = [];
      const heapMb = () => Math.round(process.memoryUsage().heapUsed / 1048576);
      for (const entity of ['trips', 'cleaning', 'overtime', 'fuel', 'food', 'maintenance', 'fastag']) {
        if (heapMb() > WARMUP_HEAP_LIMIT_MB) break;
        try { await db.repo(entity).findAll(); loaded.push(entity); } catch (err) { logger.warn('warmup.failed', { entity, message: err.message }); }
      }
      try { if (app.locals.dashboardService) await app.locals.dashboardService.summary(); } catch (err) { logger.warn('warmup.failed', { entity: 'dashboard', message: err.message }); }
      logger.info('warmup.done', { bigTabs: loaded, heapMb: heapMb() });
      // Archive: checked after start and every 3 hours; it only runs when rows are older than the kept 5 months,
      // so in practice once a month (on the 1st, or the first time the server is awake after it).
      const check = () => app.locals.archive.autoRun().catch((err) => logger.warn('archive.auto_failed', { message: err.message }));
      if (archiveClient) { check(); setInterval(check, 3 * 60 * 60 * 1000).unref(); }
    })();
    if (process.env.STARTUP_IMPORT) {
      const drive = (process.env.FASTAG_FOLDER_ID || process.env.FOOD_FOLDER_ID) ? createDriveReader({ clientEmail, privateKey }) : null;
      runStartupImport({ app, drive, logger }).catch((err) => logger.error('startup_import.crashed', { message: err.message }));
    }
  });

  const shutdown = (signal) => {
    logger.info('server.stopping', { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => logger.error('process.unhandled_rejection', { error: reason }));
}

main();
