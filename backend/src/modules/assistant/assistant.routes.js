'use strict';

const express = require('express');

/**
 * /api/v1/assistant – Ask OTMS, the read-only help bot (every signed-in user; cost answers only for reports:read).
 *   GET  /samples          example questions for the panel
 *   POST /ask { question } the answer: lines, optional table, links to the screens
 */
function assistantRoutes({ service }) {
  const r = express.Router();
  r.get('/samples', (req, res) => { res.json({ data: service.samples(req.user) }); });
  r.post('/ask', express.json({ limit: '4kb' }), async (req, res) => {
    res.json({ data: await service.ask({ question: req.body && req.body.question, user: req.user }) });
  });
  return r;
}

module.exports = { assistantRoutes };
