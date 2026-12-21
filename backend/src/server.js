'use strict';

const { loadEnv } = require('./config/env');
const { createSheetsClient } = require('./db/sheetsClient');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { logger } = require('./utils/logger');

function main() {
  let config;
  try {
    config = loadEnv();
  } catch (err) {
    // Variable names only — never values.
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }

  const { spreadsheetId, authSpreadsheetId, clientEmail, privateKey } = config.sheets;
  const client = createSheetsClient({ spreadsheetId, clientEmail, privateKey });
  const authClient = createSheetsClient({ spreadsheetId: authSpreadsheetId, clientEmail, privateKey });
  const db = createDb({ client, authClient, cacheTtlMs: config.cacheTtlMs });
  const app = createApp({ config, db, logger });

  const server = app.listen(config.port, () => {
    // The service-account address is not secret; logging it shows which
    // account the spreadsheets must be shared with. The key is never logged.
    logger.info('server.started', { port: config.port, env: config.nodeEnv, serviceAccount: clientEmail });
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
