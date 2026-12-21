'use strict';

/**
 * The refresh token lives in an HttpOnly cookie, so page JavaScript (and any
 * injected script) can never read it. It is only sent to /api/v1/auth.
 *
 * Production: Secure + SameSite=None, because the frontend and API are on
 * different onrender.com sites. With a custom domain later
 * (otms.example.com + api.otms.example.com) this can become SameSite=Lax.
 */
const COOKIE_NAME = 'otms_rt';
const COOKIE_PATH = '/api/v1/auth';

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    const raw = part.slice(i + 1).trim();
    try { out[name] = decodeURIComponent(raw); } catch { out[name] = raw; }
  }
  return out;
}

function cookieOptions({ isProd, sameSite }) {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: sameSite || (isProd ? 'none' : 'lax'),
    path: COOKIE_PATH,
  };
}

function setRefreshCookie(res, value, { maxAgeMs, isProd, sameSite }) {
  res.cookie(COOKIE_NAME, value, { ...cookieOptions({ isProd, sameSite }), maxAge: maxAgeMs });
}

function clearRefreshCookie(res, { isProd, sameSite }) {
  res.clearCookie(COOKIE_NAME, cookieOptions({ isProd, sameSite }));
}

function readRefreshCookie(req) {
  return parseCookies(req.headers.cookie)[COOKIE_NAME] || '';
}

module.exports = { COOKIE_NAME, COOKIE_PATH, parseCookies, setRefreshCookie, clearRefreshCookie, readRefreshCookie };
