'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');

const metaOf = (req) => ({ userId: req.user.id, role: req.user.role, requestId: req.id });
function versionFrom(value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required', { fields: { expectedVersion: 'is required' } });
  return v;
}

/**
 * /api/v1/overtime
 *   GET    /rules                    OT rules from OT_Slab_Master (for the form)            overtime:read
 *   GET    /                         entries (from/to/driver/vehicle/status/slab/q) + counts overtime:read
 *   GET    /hints?driver             driver's last vehicle, rule and day salary              overtime:read
 *   GET    /report?month|from&to     approved OT per driver with the daily cap               overtime:read + reports:read
 *   GET /:id · POST / (409 DUPLICATE_ENTRY) · PATCH /:id · DELETE /:id                      overtime:read/create/update/delete
 */
function overtimeRoutes({ service }) {
  const r = express.Router();
  r.get('/rules', authorize('overtime:read'), async (req, res) => { res.json({ data: await service.rules() }); });
  r.get('/hints', authorize('overtime:read'), async (req, res) => { res.json({ data: await service.hints(req.query) }); });
  r.get('/payment', authorize('overtime:read'), async (req, res) => { res.json({ data: await service.payment(req.query) }); });
  r.get('/report', authorize('overtime:read', 'reports:read'), async (req, res) => { res.json({ data: await service.report(req.query) }); });
  r.get('/', authorize('overtime:read'), async (req, res) => { res.json(await service.list(req.query)); });
  r.get('/:id', authorize('overtime:read'), async (req, res) => { res.json({ data: await service.get(req.params.id) }); });
  r.post('/', authorize('overtime:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('overtime:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('overtime:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

/**
 * /api/v1/approvals
 *   GET  /?entity&status&from&to&q   entries to decide (Pending by default)     approvals:read
 *   GET  /count                      pending entries per type                   approvals:read
 *   GET  /history?entity&record      decisions (Approvals tab)                  approvals:read
 *   POST /decide                     { entity, action, items:[{id,version}], comment }   approvals:approve (+ <entity>:approve)
 */
function approvalsRoutes({ service }) {
  const r = express.Router();
  r.get('/count', authorize('approvals:read'), async (req, res) => { res.json({ data: await service.pendingCounts() }); });
  r.get('/history', authorize('approvals:read'), async (req, res) => { res.json(await service.history(req.query)); });
  r.get('/', authorize('approvals:read'), async (req, res) => { res.json(await service.list(req.query, metaOf(req))); });
  r.post('/decide', authorize('approvals:approve'), async (req, res) => { res.json({ data: await service.decide(req.body || {}, metaOf(req)) }); });
  return r;
}

/**
 * /api/v1/audit   (audit:read – Super Admin, Admin, Manager)
 *   GET /?from&to&entity&user&action&record&q&page   newest first, changed fields
 *   GET /:id                                         one entry with the full before / after
 */
function auditRoutes({ service }) {
  const r = express.Router();
  r.use(authorize('audit:read'));
  r.get('/', async (req, res) => { res.json(await service.list(req.query)); });
  r.get('/:id', async (req, res) => { res.json({ data: await service.get(req.params.id) }); });
  return r;
}

module.exports = { overtimeRoutes, approvalsRoutes, auditRoutes };
