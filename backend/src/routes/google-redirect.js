'use strict';

/**
 * Google sign-in by redirect (30 Dec 2026). On phones the Google pop-up can fail with Google's own
 * "400. That's an error … malformed" page, so the sign-in page on a phone asks Google to send the person back with
 * a form POST to POST /api/v1/auth/google/redirect instead. This route:
 *   1. checks the nonce inside the ID token was issued by OTMS in the last hour (signed with the access-token
 *      secret, so another site cannot replay a token made for its own page),
 *   2. signs in exactly like POST /api/v1/auth/google (same checks, audit and Google-only rule),
 *   3. sets the refresh cookie and sends the browser back to OTMS (303). The page then picks the session up with the
 *      normal refresh call. Errors go back to the sign-in page as a short code; no token or email is put in the URL.
 * Mounted before the CORS check: Google's form POST comes from https://accounts.google.com.
 */
const { createHmac, timingSafeEqual } = require('node:crypto');
const { setRefreshCookie } = require('../auth/cookies');

const NONCE_MAX_AGE_MS = 60 * 60 * 1000; // the sign-in page may stay open a while
const MAX_BODY = 16 * 1024;

const sign = (secret, ts) => createHmac('sha256', String(secret)).update(`otms-google-nonce.${ts}`).digest('base64url');

function makeNonce(secret, now = Date.now()) {
  const ts = String(now);
  return `${ts}.${sign(secret, ts)}`;
}

function nonceOk(nonce, secret, now = Date.now()) {
  const m = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(String(nonce || ''));
  if (!m || !secret) return false;
  const age = now - Number(m[1]);
  if (age < -60 * 1000 || age > NONCE_MAX_AGE_MS) return false;
  const want = Buffer.from(sign(secret, m[1]));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The nonce claim of an ID token (not yet verified: only used as a gate before the full check). */
function nonceOf(credential) {
  const part = String(credential || '').split('.')[1];
  if (!part) return '';
  try { return String(JSON.parse(Buffer.from(part, 'base64url').toString('utf8')).nonce || ''); } catch { return ''; }
}

async function readForm(req) {
  if (req.body && typeof req.body === 'object' && req.body.credential) return req.body;
  let text = typeof req.rawBody === 'string' ? req.rawBody : null;
  if (text === null && typeof req.on === 'function') {
    text = await new Promise((resolve, reject) => {
      let size = 0; const parts = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { code: 'TOO_LARGE' })); req.destroy?.(); return; } parts.push(c); });
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      req.on('error', reject);
    });
  }
  if (!text || text.length > MAX_BODY) return {};
  return Object.fromEntries(new URLSearchParams(text));
}

function appUrl(config) {
  const list = config.corsOrigins || [];
  return list.find((o) => /otms-web\./.test(o)) || list.find((o) => /^https:/.test(o)) || list[0] || '';
}

function googleRedirect({ authService, config }) {
  const secret = config.jwt && config.jwt.accessSecret;
  const cookieCfg = { isProd: config.isProd, sameSite: config.auth.cookieSameSite };
  const back = (res, query) => {
    res.set('Cache-Control', 'no-store');
    res.status(303).set('Location', `${appUrl(config)}/?${query}#/`).end();
  };
  return async (req, res) => {
    let form = {};
    try { form = await readForm(req); } catch { return back(res, 'gerr=failed'); }
    // Google's button (phones) posts "credential"; the OTMS button posts Google's standard "id_token" (30 Dec 2026).
    if (form.error) return back(res, `gerr=${form.error === 'access_denied' ? 'cancelled' : 'failed'}`);
    const credential = String(form.credential || form.id_token || '');
    if (!credential || credential.length > 8192) return back(res, 'gerr=failed');
    if (!nonceOk(nonceOf(credential), secret)) return back(res, 'gerr=expired');
    try {
      const result = await authService.loginWithGoogle({ credential, meta: { ip: req.ip, userAgent: req.get('User-Agent'), requestId: req.id } });
      if (result.refreshCookie) setRefreshCookie(res, result.refreshCookie.value, { ...cookieCfg, maxAgeMs: result.refreshCookie.maxAgeMs });
      return back(res, 'g=1');
    } catch (err) {
      return back(res, `gerr=${err && err.status === 401 ? 'not_registered' : 'failed'}`);
    }
  };
}

module.exports = { googleRedirect, makeNonce, nonceOk, nonceOf, appUrl };
