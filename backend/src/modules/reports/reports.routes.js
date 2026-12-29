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
 *   GET /vehicle-entries?vehicle&from&to every entry behind one vehicle's figures
 *   GET /drivers?from&to                driver performance scorecard
 *   GET /tyres                          tyre KM run and cost per KM
 *   GET /compliance?days                document expiry and compliance
 *   GET /entry-status?from&to&modules  modules not fully entered in the period (warning on the cost reports)
 *   GET /entry-tracking?from&to         entries per vehicle and module with the latest approval status
 *   GET /entry-tracking/vehicle?vehicle&from&to   every entry of one vehicle
 */
function reportsRoutes({ service, mis, tracking }) {
  const r = express.Router();
  // Food allowance report: moved to Expenses › Food allowance (26 Dec 2026) – anyone who can read food entries.
  r.get('/food', authorize('food:read'), async (req, res) => { res.json({ data: await service.moduleTotals('food', req.query) }); });
  r.use(authorize('reports:read'));
  r.get('/vehicle-costs', async (req, res) => { res.json({ data: await service.vehicleCosts(req.query) }); });
  // Fleet MIS: cost and cost per KM, KMPL, utilization, trend, top 10 (GET /mis) and alerts with insights (GET /alerts).
  if (mis) {
    r.get('/mis', async (req, res) => { res.json({ data: await mis.summary(req.query) }); });
    r.get('/alerts', async (req, res) => { res.json({ data: await mis.alerts(req.query) }); });
    r.get('/vehicle-entries', async (req, res) => {
      if (!req.query.vehicle) throw new ValidationError('vehicle is required');
      res.json({ data: await mis.vehicleEntries(req.query) });
    });
    r.get('/drivers', async (req, res) => { res.json({ data: await mis.drivers(req.query) }); });
    r.get('/tyres', async (req, res) => { res.json({ data: await mis.tyres(req.query) }); });
    r.get('/compliance', async (req, res) => { res.json({ data: await mis.compliance(req.query) }); });
    r.get('/mis-pack', async (req, res) => { res.json({ data: await mis.pack(req.query) }); });
  }
  if (tracking) {
    r.get('/entry-tracking', async (req, res) => { res.json({ data: await tracking.summary(req.query) }); });
    r.get('/entry-status', async (req, res) => { res.json({ data: await tracking.entryStatus(req.query) }); });
    r.get('/entry-tracking/vehicle', async (req, res) => {
      if (!req.query.vehicle) throw new ValidationError('vehicle is required');
      res.json({ data: await tracking.vehicle(req.query) });
    });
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
  r.get('/', authorize('dashboard:read'), async (req, res) => { res.json({ data: await service.summary(req.query) }); });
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
