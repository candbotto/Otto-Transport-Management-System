'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');

/**
 * /api/v1/sms (29 Dec 2026) – OpenSMS gateway. The API key never leaves the server.
 *   GET  /status                       configured?, mode (test / live), test number, today's count, queue (sms:read)
 *   PUT  /settings  { mode, testTo, dailyLimit, executives }   (sms:manage; live switch: Super Admin only)
 *   POST /test      { to, message }    admin test SMS to the number typed (sms:manage)
 *   GET  /history   ?from&to&status&kind&event&q&page     SMS_Log with counts (sms:read)
 *   POST /:id/retry  · POST /:id/cancel                    (sms:create)
 *   GET  /templates · POST /templates (sms:manage)
 *   GET  /employees · POST /employees (one) · POST /employees/import { rows, dryRun }   (sms:manage)
 *   GET  /breakdown/suggest ?vehicle&date    places the bus runs that day (sms:create)
 *   POST /breakdown/preview · POST /breakdown/send   (sms:create)
 *   GET  /breakdown/events                                 (sms:read)
 *   POST /breakdown/:id/channel-posted                     the WhatsApp channel post was made (sms:create)
 * Sending endpoints are limited to 6 requests a minute per person on top of the global API limit.
 */
function smsRoutes({ service }) {
  const r = express.Router();
  const ctx = (req) => ({ userId: req.user.id, requestId: req.id });
  const hits = new Map();
  const limit = (req, res, next) => {
    const key = req.user.id; const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => t > now - 60000);
    if (list.length >= 6) { res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many sends in a minute – wait a moment and try again.', requestId: req.id } }); return; }
    list.push(now); hits.set(key, list); next();
  };

  r.get('/status', authorize('sms:read'), async (req, res) => { res.json({ data: await service.status() }); });
  r.put('/settings', authorize('sms:manage'), async (req, res) => {
    res.json({ data: await service.saveSettings(req.body || {}, { id: req.user.id, role: req.user.role, requestId: req.id }) });
  });
  r.post('/test', authorize('sms:manage'), limit, async (req, res) => { res.json({ data: await service.test(req.body || {}, ctx(req)) }); });
  r.get('/history', authorize('sms:read'), async (req, res) => { res.json({ data: await service.history(req.query) }); });
  r.post('/:id/retry', authorize('sms:create'), limit, async (req, res) => { res.json({ data: await service.retry(req.params.id, ctx(req)) }); });
  r.post('/:id/cancel', authorize('sms:create'), async (req, res) => { res.json({ data: await service.cancel(req.params.id, ctx(req)) }); });

  r.get('/templates', authorize('sms:read'), async (req, res) => { res.json({ data: await service.templates() }); });
  r.post('/templates', authorize('sms:manage'), async (req, res) => { res.json({ data: await service.saveTemplate(req.body || {}, ctx(req)) }); });

  r.get('/employees', authorize('sms:manage'), async (req, res) => { res.json({ data: await service.employees(req.query) }); });
  r.post('/employees', authorize('sms:manage'), async (req, res) => { res.json({ data: await service.saveEmployee(req.body || {}, ctx(req)) }); });
  r.post('/employees/import', authorize('sms:manage'), async (req, res) => { res.json({ data: await service.importEmployees(req.body || {}, ctx(req)) }); });

  r.get('/breakdown/suggest', authorize('sms:create'), async (req, res) => { res.json({ data: await service.suggest(req.query) }); });
  r.post('/breakdown/preview', authorize('sms:create'), async (req, res) => { res.json({ data: await service.preview(req.body || {}) }); });
  r.post('/breakdown/send', authorize('sms:create'), limit, async (req, res) => { res.json({ data: await service.sendBreakdown(req.body || {}, ctx(req)) }); });
  r.get('/breakdown/events', authorize('sms:read'), async (req, res) => { res.json({ data: await service.events(req.query) }); });
  r.post('/breakdown/:id/channel-posted', authorize('sms:create'), async (req, res) => { res.json({ data: await service.channelPosted(req.params.id, ctx(req)) }); });
  r.post('/breakdown/:id/keypad-sent', authorize('sms:create'), async (req, res) => { res.json({ data: await service.markDone(req.params.id, 'keypad', ctx(req)) }); });
  return r;
}

module.exports = { smsRoutes };
