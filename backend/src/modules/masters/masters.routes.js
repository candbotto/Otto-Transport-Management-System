'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');
const { hasPermission } = require('../../config/roles');

const metaOf = (req) => ({ userId: req.user.id, requestId: req.id });

function versionFrom(value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required', { fields: { expectedVersion: 'is required' } });
  return v;
}

/**
 * REST routes for one master, e.g. /api/v1/vehicles:
 *   GET    /           list (?active=1 for active only)   <perm>:read
 *   GET    /:id        one record                          <perm>:read
 *   POST   /           create                              <perm>:create
 *   PATCH  /:id        update   { expectedVersion, ... }   <perm>:update
 *   DELETE /:id?expectedVersion=N   soft delete            <perm>:delete
 */
function masterRoutes(service) {
  const { perm } = service.def;
  const router = express.Router();
  // 29 Dec 2026: cost fields (vehicle EMI / insurance cost, driver salary) – only roles with reports:read
  // (Super Admin, Admin) get them in answers or may change them; for everyone else they are left out both ways.
  const costFields = service.def.costFields || [];
  const seesCost = (req) => !costFields.length || hasPermission(req.user.role, 'reports:read');
  const hide = (req, x) => {
    if (seesCost(req) || !x || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map((r) => hide(req, r));
    const out = { ...x }; for (const k of costFields) delete out[k]; return out;
  };
  const inbound = (req) => { const b = { ...(req.body || {}) }; if (!seesCost(req)) for (const k of costFields) delete b[k]; return b; };

  router.get('/', authorize(`${perm}:read`), async (req, res) => {
    res.json({ data: hide(req, await service.list({ includeInactive: req.query.active !== '1' })) });
  });

  router.get('/:id', authorize(`${perm}:read`), async (req, res) => {
    res.json({ data: hide(req, await service.get(req.params.id)) });
  });

  router.post('/', authorize(`${perm}:create`), async (req, res) => {
    res.status(201).json({ data: hide(req, await service.create(inbound(req), metaOf(req))) });
  });

  router.patch('/:id', authorize(`${perm}:update`), async (req, res) => {
    const body = inbound(req);
    const expectedVersion = versionFrom(body.expectedVersion);
    res.json({ data: hide(req, await service.update(req.params.id, { ...body, expectedVersion }, metaOf(req))) });
  });

  router.delete('/:id', authorize(`${perm}:delete`), async (req, res) => {
    const expectedVersion = versionFrom(req.query.expectedVersion);
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion });
    res.status(204).end();
  });

  return router;
}

module.exports = { masterRoutes };
