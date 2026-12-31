'use strict';

const express = require('express');
const { validate, EMAIL } = require('../../utils/validate');
const { authorize } = require('../../middleware/authenticate');
const { ROLE_CODES, normalizeRole } = require('../../config/roles');

const metaOf = (req) => ({ ip: req.ip, userAgent: req.get('User-Agent'), requestId: req.id });

const roleField = { type: 'string', max: 30, transform: normalizeRole, enum: undefined };
const fields = {
  displayName: { type: 'string', max: 100 },
  role: { ...roleField, pattern: new RegExp(`^(${ROLE_CODES.join('|')})$`, 'i'), patternMessage: `must be one of: ${ROLE_CODES.join(', ')}` },
  status: { type: 'string', enum: ['Active', 'Inactive'] },
  email: { type: 'string', max: 254, pattern: EMAIL, patternMessage: 'must be a valid email', allowEmpty: true },
  notes: { type: 'string', max: 500, allowEmpty: true },
};

/** /api/v1/users — user administration. Listing needs users:read; changes need users:manage. */
function usersRoutes({ usersService, authService }) {
  const router = express.Router();

  // Display names only, so entry details can say who entered or changed an entry (every signed-in user).
  router.get('/names', async (req, res) => {
    res.json({ data: await usersService.names() });
  });

  router.get('/', authorize('users:read'), async (req, res) => {
    res.json({ data: await usersService.list() });
  });

  router.post('/', authorize('users:manage'), async (req, res) => {
    const body = validate(req.body, {
      username: { type: 'string', required: true, min: 3, max: 50, pattern: /^[A-Za-z0-9._-]+$/, patternMessage: 'may use letters, numbers, dot, dash and underscore' },
      displayName: { ...fields.displayName, required: true },
      role: { ...fields.role, required: true },
      status: fields.status,
      email: fields.email,
      notes: fields.notes,
      temporaryPassword: { type: 'string', max: 128, trim: false },
    });
    res.status(201).json({ data: await usersService.create(body, { actor: req.user, meta: metaOf(req) }) });
  });

  router.patch('/:id', authorize('users:manage'), async (req, res) => {
    const body = validate(req.body, { ...fields, expectedVersion: { type: 'integer', required: true, min: 1 } });
    res.json({ data: await usersService.update(req.params.id, body, { actor: req.user, meta: metaOf(req) }) });
  });

  router.post('/:id/password', authorize('users:manage'), async (req, res) => {
    const body = validate(req.body, { temporaryPassword: { type: 'string', required: true, max: 128, trim: false } });
    await usersService.assertCanManage(req.user, req.params.id); // Admin cannot reset a Super Admin's password
    await authService.setTemporaryPassword({ targetUserId: req.params.id, password: body.temporaryPassword, actor: req.user, meta: metaOf(req) });
    res.status(204).end();
  });

  return router;
}

module.exports = { usersRoutes };
