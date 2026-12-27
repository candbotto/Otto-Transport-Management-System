'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { ValidationError } = require('../../utils/errors');

/**
 * /api/v1/storage – C&B only (Super Admin and C&B Admin; never the client's Admin).
 *   GET  /          sizes of the main and archive spreadsheets, what the archive would move now, last run
 *   POST /archive   { confirm: true } – start moving rows older than the kept 5 months (runs in the background)
 *   GET  /backups         daily backups (last 30 days)                     (27 Dec 2026)
 *   GET  /backups/:date   one backup – every tab as stored that night
 *   POST /backups         take a backup now                                 storage:manage
 */
function storageRoutes({ service, archive, backup = null }) {
  const r = express.Router();
  r.get('/', authorize('storage:read'), async (req, res) => { res.json({ data: await service.summary() }); });
  r.get('/status', authorize('storage:read'), (req, res) => { res.json({ data: archive.status() }); });
  r.post('/archive', authorize('storage:manage'), async (req, res) => {
    if (!req.body || req.body.confirm !== true) throw new ValidationError('Confirm the archive run first');
    if (!archive.status().configured) throw new ValidationError('The archive sheet is not set up yet (ARCHIVE_SPREADSHEET_ID)');
    const started = !archive.status().running;
    archive.run({ trigger: 'manual', userId: req.user.id, requestId: req.id }).catch(() => {});
    res.status(202).json({ data: { started, ...archive.status() } });
  });
  r.get('/backups', authorize('storage:read'), async (req, res) => {
    res.json({ data: { enabled: Boolean(backup && backup.enabled), keepDays: backup ? backup.KEEP_DAYS : 0, list: backup ? await backup.list() : [] } });
  });
  r.get('/backups/:date', authorize('storage:read'), async (req, res) => {
    const b = backup ? await backup.get(req.params.date) : null;
    if (!b) { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No backup for that day' } }); return; }
    res.json({ data: b });
  });
  r.post('/backups', authorize('storage:manage'), async (req, res) => {
    if (!backup || !backup.enabled) throw new ValidationError('Backups run on the Cloudflare server only');
    res.json({ data: await backup.run({ trigger: 'manual', userId: req.user.id }) });
  });
  return r;
}

module.exports = { storageRoutes };
