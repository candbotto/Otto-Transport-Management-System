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

  const client = createSheetsClient(config.sheets);
  const db = createDb({ client, cacheTtlMs: config.cacheTtlMs });
  const app = createApp({ config, db, logger });

  const server = app.listen(config.port, () => {
    logger.info('server.started', { port: config.port, env: config.nodeEnv });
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
