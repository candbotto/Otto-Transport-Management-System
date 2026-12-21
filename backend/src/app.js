'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');

const { requestId } = require('./middleware/requestId');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { healthRoutes } = require('./routes/health.routes');
const { logger: defaultLogger } = require('./utils/logger');

/**
 * Builds the Express app. Middleware order matters:
 *   request ID → security headers → CORS → rate limit → body parser → routes → 404 → errors
 *
 * `db` is passed in (not created here) so tests can supply a fake.
 */
function createApp({ config, db, logger = defaultLogger }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render puts one proxy in front of the app
  app.locals.db = db;

  app.use(requestId());
  app.use(helmet());

  const allowed = new Set(config.corsOrigins);
  app.use(cors({
    origin(origin, cb) {
      // No Origin header = server-to-server or health checks; allowed.
      if (!origin || allowed.has(origin)) return cb(null, true);
      return cb(Object.assign(new Error('Origin not allowed'), { code: 'CORS_REJECTED' }));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  }));

  app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait and try again.', requestId: req.id },
    }),
  }));

  app.use(express.json({ limit: '100kb' }));

  app.use('/api/v1/health', healthRoutes());
  // Business modules (vehicles, trips, …) are mounted here from Phase 3 onwards.

  app.use(notFound());
  app.use(errorHandler({ logger }));
  return app;
}

module.exports = { createApp };
