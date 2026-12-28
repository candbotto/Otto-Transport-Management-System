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
 *   POST /:module/:month/docs  { type, fileName, mimeType, data (base64) } attach a copy  bills:create
 *   GET  /docs/:id/file        view / download an attached copy                          bills:read
 *   DELETE /docs/:id           take a document off the bill (Admins)                     bills:create
 */
function billsRoutes({ service }) {
  const r = express.Router();
  r.get('/', authorize('bills:read'), async (req, res) => { res.json(await service.list(req.query, metaOf(req))); });
  r.get('/notifications', authorize('bills:read'), async (req, res) => { res.json(await service.notifications(metaOf(req))); });
  r.get('/levels', authorize('bills:read'), async (req, res) => { res.json({ data: await service.levels() }); });
  r.get('/docs/:id/file', authorize('bills:read'), async (req, res) => {
    const f = await service.docFile(req.params.id);
    const ascii = String(f.name || 'document').replace(/[^\x20-\x7e]+/g, ' ').replace(/"/g, "'");
    res.setHeader('Content-Type', f.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name || 'document')}`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(typeof Buffer !== 'undefined' ? Buffer.from(f.bytes) : f.bytes);
  });
  r.delete('/docs/:id', authorize('bills:create'), async (req, res) => { res.json({ data: await service.removeDoc(req.params.id, metaOf(req)) }); });
  r.post('/:module/:month/docs', authorize('bills:create'), async (req, res) => { res.json({ data: await service.attach(req.params.module, req.params.month, req.body || {}, metaOf(req)) }); });
  r.get('/:module/:month/signoff', authorize('bills:read'), async (req, res) => { res.json({ data: await service.signoff(req.params.module, req.params.month) }); });
  r.get('/:module/:month', authorize('bills:read'), async (req, res) => { res.json({ data: await service.get(req.params.module, req.params.month, metaOf(req)) }); });
  r.post('/send', authorize('bills:create'), async (req, res) => { res.json({ data: await service.send(req.body || {}, metaOf(req)) }); });
  r.post('/decide', authorize('bills:approve'), async (req, res) => { res.json({ data: await service.decide(req.body || {}, metaOf(req)) }); });
  return r;
}

module.exports = { billsRoutes };
