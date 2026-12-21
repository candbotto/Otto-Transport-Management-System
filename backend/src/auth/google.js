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
function createGoogleVerifier({ clientId, allowedDomains = [], OAuth2Client } = {}) {
  if (!clientId) return null;
  // eslint-disable-next-line global-require
  const Client = OAuth2Client || require('google-auth-library').OAuth2Client;
  const client = new Client(clientId);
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

module.exports = { createGoogleVerifier };
