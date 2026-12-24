'use strict';

const { loadEnv } = require('./config/env');
const { createSheetsClient } = require('./db/sheetsClient');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { logger } = require('./utils/logger');
const { runStartupImport, createDriveReader } = require('./jobs/startupImport');

function main() {
  let config;
  try {
    config = loadEnv();
  } catch (err) {
    // Variable names only — never values.
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }

  const { spreadsheetId, authSpreadsheetId, reminderSheetId, clientEmail, privateKey } = config.sheets;
  const client = createSheetsClient({ spreadsheetId, clientEmail, privateKey });
  const authClient = createSheetsClient({ spreadsheetId: authSpreadsheetId, clientEmail, privateKey });
  // Read-only use: document / licence expiry dates from the Otto Reminder Sheet.
  const reminderClient = reminderSheetId ? createSheetsClient({ spreadsheetId: reminderSheetId, clientEmail, privateKey }) : null;
  const db = createDb({ client, authClient, cacheTtlMs: config.cacheTtlMs });
  const app = createApp({ config, db, logger, reminderClient });

  const server = app.listen(config.port, () => {
    // The service-account address is not secret; logging it shows which
    // account the spreadsheets must be shared with. The key is never logged.
    logger.info('server.started', { port: config.port, env: config.nodeEnv, serviceAccount: clientEmail });
    if (reminderClient) app.locals.documentSync.startSchedule();
    // Load the small lists every form needs right away, so the first screens after a wake-up do not wait.
    // (The big transaction tabs are read when first opened, to keep memory low on the 512 MB server.)
    (async () => {
      for (const entity of ['vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs', 'users']) {
        try { await db.repo(entity).findAll(); } catch (err) { logger.warn('warmup.failed', { entity, message: err.message }); }
      }
      logger.info('warmup.done');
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
