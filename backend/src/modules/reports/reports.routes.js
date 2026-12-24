'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');

const MODULES = ['fuel', 'maintenance', 'fastag', 'food'];

/**
 * /api/v1/reports – every cost figure. reports:read = Super Admin and Admin only.
 *   GET /vehicle-costs?from&to          cost per vehicle, cost per KM / employee, KM per litre, control flags
 *   GET /fuel|maintenance|fastag|food   that module's cost tables for the filters (by vehicle, by driver, monthly…)
 *   GET /mis?from&to                    Fleet MIS (see mis.service.js)
 *   GET /alerts?from&to&<limits>        alerts with the problem, rupee impact and an action
 */
function reportsRoutes({ service, mis }) {
  const r = express.Router();
  r.use(authorize('reports:read'));
  r.get('/vehicle-costs', async (req, res) => { res.json({ data: await service.vehicleCosts(req.query) }); });
  // Fleet MIS: cost and cost per KM, KMPL, utilization, trend, top 10 (GET /mis) and alerts with insights (GET /alerts).
  if (mis) {
    r.get('/mis', async (req, res) => { res.json({ data: await mis.summary(req.query) }); });
    r.get('/alerts', async (req, res) => { res.json({ data: await mis.alerts(req.query) }); });
  }
  r.get('/:module', async (req, res) => {
    if (!MODULES.includes(req.params.module)) throw new ValidationError('Unknown report');
    res.json({ data: await service.moduleTotals(req.params.module, req.query) });
  });
  return r;
}

/** /api/v1/dashboard – operational figures for everyone with dashboard:read (no costs). */
function dashboardRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('dashboard:read'), async (req, res) => { res.json({ data: await service.summary() }); });
  return r;
}

/**
 * /api/v1/documents – expiry dates synced from the Otto Reminder Sheet.
 *   GET  /sync   last sync (time, what changed, or why it failed)   dashboard:read
 *   POST /sync   run it now                                         vehicles:update
 */
function documentsRoutes({ service }) {
  const r = express.Router();
  r.get('/sync', authorize('dashboard:read'), async (req, res) => { res.json({ data: service.status() }); });
  r.post('/sync', authorize('vehicles:update'), async (req, res) => {
    res.json({ data: await service.run({ trigger: 'manual', userId: req.user.id, requestId: req.id }) });
  });
  return r;
}

module.exports = { reportsRoutes, dashboardRoutes, documentsRoutes };
