'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');

const metaOf = (req) => ({ userId: req.user.id, role: req.user.role, requestId: req.id });

/**
 * /api/v1/bills – monthly bills with three-level approval (27 Dec 2026)
 *   GET  /?from&to&view=mine|all        bills by month and module                       bills:read
 *   GET  /notifications                 the bell: waiting / sent back / approved for me  bills:read
 *   GET  /levels                        approver per level                               bills:read
 *   GET  /:module/:month                one bill: figures, checks, breakdown, decisions  bills:read
 *   GET  /:module/:month/signoff        names and dates for printed payment sheets       bills:read
 *   POST /send   { module, month, comment }                                              bills:create
 *   POST /decide { module, month, version, action: approve|reject|reopen, comment }      bills:approve
 */
function billsRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('bills:read'), async (req, res) => { res.json(await service.list(req.query, metaOf(req))); });
  r.get('/notifications', authorize('bills:read'), async (req, res) => { res.json(await service.notifications(metaOf(req))); });
  r.get('/levels', authorize('bills:read'), async (req, res) => { res.json({ data: await service.levels() }); });
  r.get('/:module/:month/signoff', authorize('bills:read'), async (req, res) => { res.json({ data: await service.signoff(req.params.module, req.params.month) }); });
  r.get('/:module/:month', authorize('bills:read'), async (req, res) => { res.json({ data: await service.get(req.params.module, req.params.month, metaOf(req)) }); });
  r.post('/send', authorize('bills:create'), async (req, res) => { res.json({ data: await service.send(req.body || {}, metaOf(req)) }); });
  r.post('/decide', authorize('bills:approve'), async (req, res) => { res.json({ data: await service.decide(req.body || {}, metaOf(req)) }); });
  return r;
}

module.exports = { billsRoutes };
