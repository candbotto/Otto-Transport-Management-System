'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');
const { entriesOnly } = require('./expense.access');
const { hasPermission } = require('../../config/roles');

const metaOf = (req) => ({ userId: req.user.id, requestId: req.id });
function versionFrom(value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required', { fields: { expectedVersion: 'is required' } });
  return v;
}
const importOpts = (req) => ({
  dryRun: !(req.body && req.body.dryRun === false),
  file: String((req.body && req.body.file) || '').slice(0, 120),
  ...metaOf(req),
});

/**
 * /api/v1/fastag
 *   GET    /                      list + totals + vehicle-wise expense      fastag:read
 *   POST   /import                { rows, file, dryRun } statement rows      fastag:create
 *   POST   /                      add entry (409 DUPLICATE_ENTRY)            fastag:create
 *   PATCH  /:id                   edit a hand-entered row                    fastag:update
 *   DELETE /:id?expectedVersion=N soft delete                                fastag:delete
 */
function fastagRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('fastag:read'), async (req, res) => { res.json(entriesOnly(req, await service.list(req.query))); });
  r.post('/import', authorize('fastag:create'), async (req, res) => {
    res.json({ data: await service.importStatement((req.body || {}).rows, importOpts(req)) });
  });
  r.post('/', authorize('fastag:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('fastag:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('fastag:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

/**
 * /api/v1/food
 *   GET / · GET /:id · POST / (409 DUPLICATE_ENTRY) · PATCH /:id · DELETE /:id   food:read/create/update/delete
 *   POST /import  { rows, file, dryRun }  old food sheet rows                   food:manage (Super Admin)
 */
function foodRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('food:read'), async (req, res) => { res.json(entriesOnly(req, await service.list(req.query))); });
  r.post('/import', authorize('food:manage'), async (req, res) => {
    const { review, ...summary } = await service.importRows((req.body || {}).rows, importOpts(req));
    res.json({ data: { ...summary, reviewRows: review.length } });
  });
  r.post('/import-tab', authorize('food:manage'), async (req, res) => {
    res.json({ data: await service.importFromTab({ dryRun: !(req.body && req.body.dryRun === false), ...metaOf(req) }) });
  });
  r.get('/hints', authorize('food:read'), async (req, res) => { res.json({ data: await service.hints(req.query) }); });
  r.get('/:id', authorize('food:read'), async (req, res) => { res.json({ data: await service.get(req.params.id) }); });
  r.post('/', authorize('food:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('food:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('food:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

/**
 * /api/v1/fuel
 *   GET    /                      list + totals + vehicle-wise fuel expense   fuel:read
 *   POST   /import                { dryRun } import the IMPORT_Fuel_Transactions tab   fuel:manage (Super Admin)
 *   POST   /import-file           { rows, file, dryRun } fuel bills from a file       fuel:create
 *   DELETE /:id?expectedVersion=N soft delete                                  fuel:delete
 */
function fuelRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('fuel:read'), async (req, res) => { res.json(entriesOnly(req, await service.list(req.query))); });
  r.post('/import', authorize('fuel:manage'), async (req, res) => {
    res.json({ data: await service.importFromTab({ dryRun: !(req.body && req.body.dryRun === false), ...metaOf(req) }) });
  });
  // 30 Dec 2026 (audit priority 2): fuel bills from an Excel / CSV file, same checks as the form; preview with dryRun.
  // The money total is shown only to roles that see costs (Super Admin, Admin).
  r.post('/import-file', authorize('fuel:create'), async (req, res) => {
    const b = req.body || {};
    const out = await service.importFile(b.rows, { dryRun: b.dryRun !== false, file: b.file, ...metaOf(req) });
    if (!hasPermission(req.user.role, 'reports:read')) delete out.amount;
    res.json({ data: out });
  });
  r.get('/hints', authorize('fuel:read'), async (req, res) => { res.json({ data: await service.hints(req.query) }); });
  // New bunk typed on the fuel form → Vendor_Master (category Fuel).
  r.post('/vendors', authorize('fuel:create'), async (req, res) => {
    res.status(201).json({ data: await service.addVendor((req.body || {}).name, { userId: req.user.id, requestId: req.id }) });
  });
  r.post('/', authorize('fuel:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('fuel:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('fuel:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

/**
 * /api/v1/maintenance
 *   GET    /                      list + totals + vehicle-wise, vendor-wise, monthly   maintenance:read
 *   POST   /import                { dryRun } import IMPORT_Maintenance_Transactions      maintenance:manage (Super Admin)
 *   POST   /relink-vendors        { dryRun } link bills without a vendor to the vendor master   maintenance:manage
 *   DELETE /:id?expectedVersion=N soft delete                                          maintenance:delete
 */
function maintenanceRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('maintenance:read'), async (req, res) => { res.json(entriesOnly(req, await service.list(req.query))); });
  r.post('/import', authorize('maintenance:manage'), async (req, res) => {
    res.json({ data: await service.importFromTab({ dryRun: !(req.body && req.body.dryRun === false), ...metaOf(req) }) });
  });
  r.post('/relink-vendors', authorize('maintenance:manage'), async (req, res) => {
    res.json({ data: await service.relinkVendors({ dryRun: !(req.body && req.body.dryRun === false), ...metaOf(req) }) });
  });
  r.get('/hints', authorize('maintenance:read'), async (req, res) => { res.json({ data: await service.hints(req.query) }); });
  // New vendor typed on the maintenance form → Vendor_Master (category Maintenance).
  r.post('/vendors', authorize('maintenance:create'), async (req, res) => {
    res.status(201).json({ data: await service.addVendor((req.body || {}).name, { userId: req.user.id, requestId: req.id }) });
  });
  r.post('/', authorize('maintenance:create'), async (req, res) => { res.status(201).json({ data: await service.create(req.body, metaOf(req)) }); });
  r.patch('/:id', authorize('maintenance:update'), async (req, res) => {
    const body = req.body || {};
    res.json({ data: await service.update(req.params.id, { ...body, expectedVersion: versionFrom(body.expectedVersion) }, metaOf(req)) });
  });
  r.delete('/:id', authorize('maintenance:delete'), async (req, res) => {
    await service.remove(req.params.id, { ...metaOf(req), expectedVersion: versionFrom(req.query.expectedVersion) });
    res.status(204).end();
  });
  return r;
}

module.exports = { fastagRoutes, foodRoutes, fuelRoutes, maintenanceRoutes };
