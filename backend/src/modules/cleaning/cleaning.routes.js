'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');

const metaOf = (req) => ({ userId: req.user.id, requestId: req.id });
function versionFrom(value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required', { fields: { expectedVersion: 'is required' } });
  return v;
}

/**
 * /api/v1/cleaning
 *   GET    /                         checks (month / from / to / vehicle / driverKey / result / failed / q) + totals   cleaning:read
 *   GET    /day?date=YYYY-MM-DD      daily sheet: that day's trips with checks already entered                        cleaning:read
 *   POST   /day                      { date, entries[] } save the daily sheet                                         cleaning:create
 *   GET    /suggest?date&vehicle     driver and route of that vehicle's trip that day                                 cleaning:read
 *   (months, working-days, summary: also need reports:read – cost figures are for Super Admin / Admin)
 *   GET    /months                   every month: drivers, eligible days, payable                                     cleaning:read
 *   GET    /working-days             working days entered for each month                                              cleaning:read
 *   PUT    /working-days/:month      { Working_Days, Fixed_Amount, Notes }                                            cleaning:update
 *   GET    /summary/:month           monthly cleaning amount report                                                   cleaning:read
 *   POST   /summary/:month/save      write the report into Cleaning_Monthly_Summary                                   cleaning:update
 *   GET /:id · POST / (409 DUPLICATE_ENTRY) · PATCH /:id · DELETE /:id                                                cleaning:read/create/update/delete
 */
function cleaningRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('cleaning:read'), async (req, res) => { res.json(await service.list(req.query)); });
  r.get('/day', authorize('cleaning:read'), async (req, res) => { res.json({ data: await service.day(req.query.date) }); });
  r.post('/day', authorize('cleaning:create'), async (req, res) => { res.json({ data: await service.saveDay(req.body || {}, metaOf(req)) }); });
  r.get('/suggest', authorize('cleaning:read'), async (req, res) => { res.json({ data: await service.suggest(req.query) }); });
  r.get('/months', authorize('cleaning:read', 'reports:read'), async (req, res) => { res.json({ data: await service.months() }); });
  r.get('/working-days', authorize('cleaning:read', 'reports:read'), async (req, res) => { res.json({ data: await service.listMonths() }); });
  r.get('/working-days/:month', authorize('cleaning:read', 'reports:read'), async (req, res) => { res.json({ data: await service.monthSetting(req.params.month) }); });
  r.put('/working-days/:month', authorize('cleaning:update', 'reports:read'), async (req, res) => {
    res.json({ data: await service.setMonth(req.params.month, req.body || {}, metaOf(req)) });
  });
  r.get('/summary/:month', authorize('cleaning:read', 'reports:read'), async (req, res) => { res.json({ data: await service.summary(req.params.month) }); });
  r.post('/summary/:month/save', authorize('cleaning:update', 'reports:read'), async (req, res) => {
    res.json({ data: await service.saveSummary(req.params.month, metaOf(req)) });
  });
  r.get('/:id', authorize('cleaning:read'), async (req, res) => { res.json({ data: await service.get(req.params.id) }); });
  r.post('/', authorize('cleaning:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('cleaning:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('cleaning:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

module.exports = { cleaningRoutes };
