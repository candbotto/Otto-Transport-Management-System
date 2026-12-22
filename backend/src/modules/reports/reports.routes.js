'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');

const MODULES = ['fuel', 'maintenance', 'fastag', 'food'];

/**
 * /api/v1/reports – every cost figure. reports:read = Super Admin and Admin only.
 *   GET /vehicle-costs?from&to          cost per vehicle, cost per KM / employee, KM per litre, control flags
 *   GET /fuel|maintenance|fastag|food   that module's cost tables for the filters (by vehicle, by driver, monthly…)
 */
function reportsRoutes({ service }) {
  const r = express.Router();
  r.use(authorize('reports:read'));
  r.get('/vehicle-costs', async (req, res) => { res.json({ data: await service.vehicleCosts(req.query) }); });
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

module.exports = { reportsRoutes, dashboardRoutes };
