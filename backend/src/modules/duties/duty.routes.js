'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');

/**
 * /api/v1/duty-plan (26 Dec 2026)
 *   GET  /?week=YYYY-MM-DD        the plan worked out from the trips (duties:read)
 *   GET  /saved?week=YYYY-MM-DD   the plan saved for that week, or null (duties:read)
 *   POST /replan { week, locked, leaves, counts }  re-plans around hand changes, leave and drivers needed (duties:read)
 *   POST /render { week, rows, leaves }            the rows as shown (after a change or swap): summary + Tamil (duties:read)
 *   POST /save { week, rows, leaves }  saves the shown plan (hand changes and leave too) into Duty_Allocations (duties:create)
 */
function dutyRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('duties:read'), async (req, res) => { res.json({ data: await service.plan(req.query) }); });
  r.get('/saved', authorize('duties:read'), async (req, res) => { res.json({ data: await service.saved(req.query) }); });
  r.post('/replan', authorize('duties:read'), async (req, res) => { res.json({ data: await service.plan(req.body || {}) }); });
  r.post('/render', authorize('duties:read'), async (req, res) => { res.json({ data: await service.render(req.body || {}) }); });
  r.post('/save', authorize('duties:create'), async (req, res) => {
    res.json({ data: await service.save(req.body || {}, { userId: req.user.id, requestId: req.id }) });
  });
  return r;
}

module.exports = { dutyRoutes };
