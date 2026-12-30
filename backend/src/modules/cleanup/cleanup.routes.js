'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');

/**
 * /api/v1/cleanup – map entries to the Driver / Vehicle / Route / Vendor masters (27–28 Dec 2026)
 *   GET  /?fuel=1     unlinked names with suggestions, and the gaps the masters can fill       cleanup:read
 *   GET  /km-overlaps trips of one vehicle whose KM ranges overlap (read-only list)            cleanup:read
 *   POST /link        { links: [{ key, id }], useMasterName, includeFuel } approved on screen   cleanup:manage
 *   POST /fill        { key, includeFuel } one kind of gap fill                                cleanup:manage
 *   POST /add-driver  { name, type } a driver who left → Driver Master as Inactive             cleanup:manage
 *   POST /fuel-drivers { items: [{ key, id }] } driver for fuel entries that have none         cleanup:manage
 */
function cleanupRoutes({ service }) {
  const r = express.Router();
  const ctx = (req) => ({ userId: req.user.id, requestId: req.id });
  r.get('/', authorize('cleanup:read'), async (req, res) => { res.json(await service.scan(req.query || {})); });
  r.get('/km-overlaps', authorize('cleanup:read'), async (req, res) => { res.json({ data: await service.kmOverlaps() }); });
  r.post('/link', authorize('cleanup:manage'), async (req, res) => { res.json({ data: await service.link(req.body || {}, ctx(req)) }); });
  r.post('/fill', authorize('cleanup:manage'), async (req, res) => { res.json({ data: await service.fill(req.body || {}, ctx(req)) }); });
  r.post('/fuel-drivers', authorize('cleanup:manage'), async (req, res) => { res.json({ data: await service.fuelDrivers(req.body || {}, ctx(req)) }); });
  r.post('/add-driver', authorize('cleanup:manage'), async (req, res) => { res.json({ data: await service.addDriver(req.body || {}, ctx(req)) }); });
  return r;
}

module.exports = { cleanupRoutes };
