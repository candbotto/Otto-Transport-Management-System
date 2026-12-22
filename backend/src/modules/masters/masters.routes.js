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

  router.get('/', authorize(`${perm}:read`), async (req, res) => {
    res.json({ data: await service.list({ includeInactive: req.query.active !== '1' }) });
  });

  router.get('/:id', authorize(`${perm}:read`), async (req, res) => {
    res.json({ data: await service.get(req.params.id) });
  });

  router.post('/', authorize(`${perm}:create`), async (req, res) => {
    res.status(201).json({ data: await service.create(req.body, metaOf(req)) });
  });

  router.patch('/:id', authorize(`${perm}:update`), async (req, res) => {
    const body = req.body || {};
    const expectedVersion = versionFrom(body.expectedVersion);
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion }, metaOf(req)) });
  });

  router.delete('/:id', authorize(`${perm}:delete`), async (req, res) => {
    const expectedVersion = versionFrom(req.query.expectedVersion);
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion });
    res.status(204).end();
  });

  return router;
}

module.exports = { masterRoutes };
