'use strict';

const express = require('express');
const { hasPermission } = require('../../config/roles');
const { ForbiddenError } = require('../../utils/errors');

/**
 * /api/v1/entry-docs – documents of Maintenance / Overtime / Cleaning / Food entries (28 Dec 2026)
 *   GET    /types/:module          document types of the module (for the form)
 *   POST   /upload                 { module, type, fileName, mimeType, data (base64) } → token for `documents`
 *   POST   /link                   { module, entryId, documents } – add files to a saved entry (module:update or create)
 *   GET    /:module/:entryId       the entry's documents
 *   GET    /file/:docId            view / download (anyone who can read the module, or bills)
 *   DELETE /:docId                 Admins only
 */
const metaOf = (req) => ({ userId: req.user.id, role: req.user.role, requestId: req.id });
const canRead = (role, module) => hasPermission(role, `${module}:read`) || hasPermission(role, 'bills:read');

function entryDocsRoutes({ service }) {
  const r = express.Router();
  r.get('/types/:module', async (req, res) => { res.json({ data: service.types(req.params.module) }); });
  r.post('/upload', async (req, res) => { res.json({ data: await service.upload(req.body || {}, metaOf(req)) }); });
  r.post('/link', async (req, res) => {
    const b = req.body || {};
    const m = service.ENTRY_DOCS[b.module];
    if (!m) throw new ForbiddenError('Documents are not used here');
    if (!hasPermission(req.user.role, `${b.module}:update`) && !hasPermission(req.user.role, `${b.module}:create`)) throw new ForbiddenError('You cannot add documents here');
    const row = (await service.entry(b.module, b.entryId));
    const n = await service.link(b.module, [{ id: row[m.id], date: row[m.date] }], b.documents, metaOf(req));
    res.json({ data: { linked: n, docs: await service.ofEntry(b.module, row[m.id]) } });
  });
  r.get('/file/:docId', async (req, res) => {
    const f = await service.file(req.params.docId);
    if (!canRead(req.user.role, f.module)) throw new ForbiddenError('You cannot open this document');
    const ascii = String(f.name || 'document').replace(/[^\x20-\x7e]+/g, ' ').replace(/"/g, "'");
    res.setHeader('Content-Type', f.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name || 'document')}`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(typeof Buffer !== 'undefined' ? Buffer.from(f.bytes) : f.bytes);
  });
  r.get('/:module/:entryId', async (req, res) => {
    if (!canRead(req.user.role, req.params.module)) throw new ForbiddenError('You cannot see these documents');
    res.json({ data: await service.ofEntry(req.params.module, req.params.entryId) });
  });
  r.delete('/:docId', async (req, res) => { res.json({ data: await service.remove(req.params.docId, metaOf(req)) }); });
  return r;
}

module.exports = { entryDocsRoutes };
