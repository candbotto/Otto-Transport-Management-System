'use strict';

const { UnauthorizedError } = require('../utils/errors');

/**
 * Verifies a Google Sign-In ID token (from Google Identity Services in the
 * browser) on the server: signature, audience (our OAuth client ID), issuer,
 * expiry, and that Google has verified the email address.
 *
 * Google sign-in does NOT create accounts: the email must already belong to
 * an active user in User_Master. Optionally restricted to company domains.
 */
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const jsonPart = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

/**
 * 30 Dec 2026: Google ID tokens checked with Web Crypto and Google's published keys, so the same code runs on
 * Cloudflare (where google-auth-library is not available – loading it there stopped the whole server) and in Node.
 * Checks: RS256 signature by a current Google key, audience = our client ID, issuer = Google, not expired (5 min clock
 * slack), issued-at not in the future. Keys are kept for the time Google's Cache-Control allows (at most 6 hours).
 */
function createWebCryptoClient(clientId, { fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  let keys = null; let until = 0;
  async function key(kid) {
    if (!keys || now() > until || !keys[kid]) {
      const res = await fetchImpl(CERTS_URL);
      if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
      const age = Number((/max-age=(\d+)/.exec(res.headers.get('cache-control') || '') || [])[1] || 3600);
      const { keys: list } = await res.json();
      keys = {};
      for (const k of list || []) {
        if (k.kty === 'RSA' && k.kid) keys[k.kid] = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      }
      until = now() + Math.min(age, 21600) * 1000;
    }
    return keys[kid];
  }
  return {
    async verifyIdToken({ idToken }) {
      const parts = String(idToken).split('.');
      if (parts.length !== 3) throw new Error('not a JWT');
      const header = jsonPart(parts[0]);
      if (header.alg !== 'RS256' || !header.kid) throw new Error('unexpected token algorithm');
      const k = await key(header.kid);
      if (!k) throw new Error('unknown Google key');
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
      if (!ok) throw new Error('bad signature');
      const p = jsonPart(parts[1]);
      const t = Math.floor(now() / 1000);
      if (p.aud !== clientId) throw new Error('wrong audience');
      if (!ISSUERS.includes(p.iss)) throw new Error('wrong issuer');
      if (!(Number(p.exp) > t - 300)) throw new Error('expired');
      if (Number(p.iat) > t + 300) throw new Error('issued in the future');
      return { getPayload: () => p };
    },
  };
}

function createGoogleVerifier({ clientId, allowedDomains = [], OAuth2Client, fetchImpl, now } = {}) {
  if (!clientId) return null;
  const client = OAuth2Client ? new OAuth2Client(clientId) : createWebCryptoClient(clientId, { fetchImpl, now });
  const domains = allowedDomains.map((d) => d.toLowerCase());

  return async function verifyGoogleCredential(credential) {
    if (typeof credential !== 'string' || credential.length < 20 || credential.length > 8192) {
      throw new UnauthorizedError('Google sign-in failed');
    }
    let payload;
    try {
      const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedError('Google sign-in failed');
    }
    if (!payload || !payload.email || payload.email_verified !== true) {
      throw new UnauthorizedError('Google account email is not verified');
    }
    const email = String(payload.email).toLowerCase();
    if (domains.length) {
      const domain = email.split('@')[1];
      const hd = String(payload.hd || '').toLowerCase();
      if (!domains.includes(domain) || (hd && !domains.includes(hd))) {
        throw new UnauthorizedError('This Google account is not allowed');
      }
    }
    return { email, name: payload.name || '' };
  };
}

module.exports = { createGoogleVerifier, createWebCryptoClient };
