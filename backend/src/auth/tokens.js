'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

/**
 * Access tokens: short-lived JWTs signed with HS256 (HMAC-SHA256).
 * Only HS256 is accepted — the "alg" in the token header is checked, never trusted.
 *
 * Refresh tokens: 256-bit random strings. Only an HMAC of the token (keyed with
 * JWT_REFRESH_SECRET) is stored, so a copy of the Sessions tab cannot be used
 * to log in.
 */
const ISSUER = 'otms-api';
const AUDIENCE = 'otms-web';
const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

const b64json = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function signAccessToken(claims, { secret, ttlSeconds = 900, now = Date.now() }) {
  if (!secret || secret.length < 32) throw new Error('Access token secret is not configured');
  const iat = Math.floor(now / 1000);
  const payload = b64json({ ...claims, iss: ISSUER, aud: AUDIENCE, typ: 'access', iat, exp: iat + ttlSeconds });
  const data = `${HEADER}.${payload}`;
  return { token: `${data}.${sign(data, secret)}`, expiresIn: ttlSeconds };
}

/** Returns the claims, or null if the token is invalid or expired. Never throws on bad input. */
function verifyAccessToken(token, { secret, now = Date.now(), leewaySeconds = 30 }) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  if (!safeEqual(sign(`${h}.${p}`, secret), s)) return null;
  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'HS256' || header.typ !== 'JWT') return null;
  if (!claims || claims.iss !== ISSUER || claims.aud !== AUDIENCE || claims.typ !== 'access') return null;
  const t = Math.floor(now / 1000);
  if (typeof claims.exp !== 'number' || t > claims.exp + leewaySeconds) return null;
  if (typeof claims.iat !== 'number' || claims.iat > t + leewaySeconds) return null;
  if (typeof claims.sub !== 'string' || typeof claims.sid !== 'string') return null;
  return claims;
}

function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

function hashRefreshToken(token, secret) {
  if (!secret || secret.length < 32) throw new Error('Refresh token secret is not configured');
  return createHmac('sha256', secret).update(String(token)).digest('base64url');
}

module.exports = { signAccessToken, verifyAccessToken, newRefreshToken, hashRefreshToken, safeEqual, ISSUER, AUDIENCE };
