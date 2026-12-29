'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const { hasPermission } = require('../../config/roles');

const metaOf = (req) => ({ userId: req.user.id, requestId: req.id });
const hasManage = (req) => hasPermission(req.user.role, 'trips:manage');

function versionFrom(value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required', { fields: { expectedVersion: 'is required' } });
  return v;
}

/**
 * /api/v1/trips
 *   GET    /                       filtered, paged list + totals        trips:read
 *   GET    /last?vehicleId=VEH-…   latest trip of a vehicle (next KM)    trips:read
 *   GET    /day-plan?date&shift    daily sheet: vehicles with usual driver/route, next KM   trips:read
 *   POST   /day                    { date, shift, entries[] } save the daily sheet          trips:create
 *   GET    /:id                    one trip                              trips:read
 *   POST   /                       create (409 DUPLICATE_TRIP / KM_OVERLAP / CONFIRM_DATE_ORDER)  trips:create
 *   PATCH  /:id                    update { expectedVersion, … }         trips:update
 *   DELETE /:id?expectedVersion=N  soft delete                           trips:delete
 *   POST   /import                 { dryRun } start preview/import       trips:manage (Super Admin)
 *   GET    /import/:jobId          import progress / result              trips:manage
 */
function tripsRoutes({ tripsService, importer }) {
  const router = express.Router();

  router.get('/', authorize('trips:read'), async (req, res) => {
    res.json(await tripsService.list(req.query));
  });

  router.get('/last', authorize('trips:read'), async (req, res) => {
    res.json({ data: await tripsService.lastForVehicle(req.query.vehicleId) });
  });

  router.get('/day-plan', authorize('trips:read'), async (req, res) => {
    res.json({ data: await tripsService.dayPlan(req.query) });
  });

  router.post('/day', authorize('trips:create'), async (req, res) => {
    res.json({ data: await tripsService.saveDay(req.body || {}, metaOf(req)) });
  });

  router.post('/import', authorize('trips:manage'), async (req, res) => {
    const dryRun = !(req.body && req.body.dryRun === false);
    const job = importer.start({ dryRun }, metaOf(req));
    res.status(202).json({ data: job });
  });

  // 30 Dec 2026 (audit priority 2): trips from an Excel / CSV file, with the same checks as the trip form (dates,
  // KM, no duplicate or overlapping KM, locked months). Preview first (dryRun), then import.
  router.post('/import-file', authorize('trips:create'), async (req, res) => {
    const b = req.body || {};
    const job = importer.start({ dryRun: b.dryRun !== false, rows: Array.isArray(b.rows) ? b.rows : [], fileName: b.file }, metaOf(req));
    res.status(202).json({ data: { ...job, fromFile: undefined } });
  });

  router.get('/import-file/:jobId', authorize('trips:create'), async (req, res) => {
    const job = importer.get(req.params.jobId);
    if (job.startedBy && req.user && job.startedBy !== req.user.id && !hasManage(req)) throw new NotFoundError('Import job not found');
    res.json({ data: { ...job, fromFile: undefined } });
  });

  router.get('/import/:jobId', authorize('trips:manage'), async (req, res) => {
    res.json({ data: importer.get(req.params.jobId) });
  });

  router.get('/:id', authorize('trips:read'), async (req, res) => {
    res.json({ data: await tripsService.get(req.params.id) });
  });

  router.post('/', authorize('trips:create'), async (req, res) => {
    res.status(201).json({ data: await tripsService.create(req.body, metaOf(req)) });
  });

  router.patch('/:id', authorize('trips:update'), async (req, res) => {
    const body = req.body || {};
    const expectedVersion = versionFrom(body.expectedVersion);
    res.json({ data: await tripsService.update(req.params.id, { ...body, expectedVersion }, metaOf(req)) });
  });

  router.delete('/:id', authorize('trips:delete'), async (req, res) => {
    const expectedVersion = versionFrom(req.query.expectedVersion);
    await tripsService.remove(req.params.id, { ...metaOf(req), expectedVersion });
    res.status(204).end();
  });

  return router;
}

module.exports = { tripsRoutes };
