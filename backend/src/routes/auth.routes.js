'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { validate } = require('../utils/validate');
const { setRefreshCookie, clearRefreshCookie, readRefreshCookie } = require('../auth/cookies');
const { authenticate } = require('../middleware/authenticate');
const { ForbiddenError } = require('../utils/errors');
const { makeNonce } = require('./google-redirect');

const metaOf = (req) => ({ ip: req.ip, userAgent: req.get('User-Agent'), requestId: req.id });

/**
 * Refresh and logout rely on the cookie, so they also require a custom header.
 * Browsers only send custom headers cross-site after a CORS check, so another
 * website cannot trigger these endpoints with the user's cookie.
 */
function requireAppHeader(req, res, next) {
  if (req.get('X-Requested-With') !== 'OTMS') return next(new ForbiddenError('Missing request header'));
  return next();
}

function authRoutes({ authService, config }) {
  const router = express.Router();
  const cookieCfg = { isProd: config.isProd, sameSite: config.auth.cookieSameSite };

  const loginLimiter = rateLimit({
    // 20 sign-ins per 15 minutes per address. Only the in-memory screen-test server sets a higher number.
    windowMs: 15 * 60 * 1000, limit: config.auth.loginRateLimit || 20, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Please wait 15 minutes.', requestId: req.id },
    }),
  });

  const send = (res, result) => {
    if (result.refreshCookie) setRefreshCookie(res, result.refreshCookie.value, { ...cookieCfg, maxAgeMs: result.refreshCookie.maxAgeMs });
    res.set('Cache-Control', 'no-store');
    res.json({ data: { accessToken: result.accessToken, expiresIn: result.expiresIn, user: result.user } });
  };

  router.post('/login', loginLimiter, async (req, res) => {
    const body = validate(req.body, {
      username: { type: 'string', required: true, max: 254 },
      password: { type: 'string', max: 256, trim: false }, // empty = first sign-in (no password yet)
    });
    send(res, await authService.login({ identifier: body.username, password: body.password || '', meta: metaOf(req) }));
  });

  router.post('/google', loginLimiter, async (req, res) => {
    const body = validate(req.body, { credential: { type: 'string', required: true, max: 8192 } });
    send(res, await authService.loginWithGoogle({ credential: body.credential, meta: metaOf(req) }));
  });

  router.get('/config', (req, res) => {
    // Public: lets the login page know which sign-in buttons to show.
    res.set('Cache-Control', 'no-store');
    res.json({ data: { googleEnabled: authService.googleEnabled, googleClientId: config.auth.googleClientId || null, adminGoogleOnly: Boolean(config.auth.adminGoogleOnly && authService.googleEnabled),
      // Phones sign in with Google by redirect; this nonce (1 hour) ties the returned token to OTMS.
      googleNonce: authService.googleEnabled && config.jwt && config.jwt.accessSecret ? makeNonce(config.jwt.accessSecret) : null } });
  });

  router.post('/refresh', requireAppHeader, async (req, res) => {
    try {
      send(res, await authService.refresh({ cookieValue: readRefreshCookie(req), meta: metaOf(req) }));
    } catch (err) {
      if (err.status === 401) clearRefreshCookie(res, cookieCfg);
      throw err;
    }
  });

  router.post('/logout', requireAppHeader, async (req, res) => {
    await authService.logout({ cookieValue: readRefreshCookie(req), meta: metaOf(req) });
    clearRefreshCookie(res, cookieCfg);
    res.status(204).end();
  });

  const requireUser = authenticate({ authService });

  router.get('/me', requireUser, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ data: await authService.me(req.user.id) });
  });

  router.post('/change-password', requireUser, async (req, res) => {
    const body = validate(req.body, {
      currentPassword: { type: 'string', max: 256, trim: false }, // not asked after a first sign-in
      newPassword: { type: 'string', required: true, max: 256, trim: false },
    });
    send(res, await authService.changePassword({ user: req.user, ...body, currentPassword: body.currentPassword || '', meta: metaOf(req) }));
  });

  return router;
}

module.exports = { authRoutes };
