'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');

/**
 * /api/v1/cleanup – link driver / vehicle names in entries to the masters (27 Dec 2026)
 *   GET  /        unlinked names with suggested matches            cleanup:read
 *   POST /link    { links: [{ key, id }] } approved on screen      cleanup:manage
 */
function cleanupRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('cleanup:read'), async (req, res) => { res.json(await service.scan()); });
  r.post('/link', authorize('cleanup:manage'), async (req, res) => {
    res.json({ data: await service.link(req.body || {}, { userId: req.user.id, requestId: req.id }) });
  });
  return r;
}

module.exports = { cleanupRoutes };
