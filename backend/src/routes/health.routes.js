'use strict';

const express = require('express');
const { version } = require('../../package.json');
const { toIstIso } = require('../utils/dates');

/**
 * GET /api/v1/health – used by Render's health check and uptime monitors.
 * It deliberately does NOT call Google Sheets (that would spend API quota on
 * every ping) and reveals nothing about configuration.
 */
function healthRoutes() {
  const router = express.Router();
  router.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ data: { status: 'ok', service: 'otms-backend', version, time: toIstIso() } });
  });
  return router;
}

module.exports = { healthRoutes };
