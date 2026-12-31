'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, needsRehash, checkPasswordPolicy } = require('../src/auth/password');
const { signAccessToken, verifyAccessToken, newRefreshToken, hashRefreshToken } = require('../src/auth/tokens');
const { parseCookies } = require('../src/auth/cookies');
const { hasPermission, normalizeRole, permissionsFor, ROLES } = require('../src/config/roles');
const { validate } = require('../src/utils/validate');
const { createGoogleVerifier } = require('../src/auth/google');
const { FAST } = require('./helpers/authFixture');

const SECRET = 'test-access-secret-0123456789abcdefghij';

test('password: hash verifies, wrong password fails, format is versioned', async () => {
  const h = await hashPassword('Test-pass-123', FAST);
  assert.match(h, /^scrypt\$1024\$8\$1\$/);
  assert.equal(await verifyPassword('Test-pass-123', h), true);
  assert.equal(await verifyPassword('Test-pass-124', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.notEqual(await hashPassword('Test-pass-123', FAST), h); // random salt
});

test('password: weak parameters are flagged for upgrade; absurd ones rejected', async () => {
  const h = await hashPassword('Test-pass-123', FAST);
  assert.equal(needsRehash(h), true);
  assert.equal(needsRehash(h, FAST), false);
  assert.equal(await verifyPassword('a', 'scrypt$999999999$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(88)), false);
});

test('password policy', () => {
  assert.deepEqual(checkPasswordPolicy('Abcdefgh12'), []);
  assert.ok(checkPasswordPolicy('short1').length);
  assert.ok(checkPasswordPolicy('onlyletterslong').length);
  assert.ok(checkPasswordPolicy('test.user99xyz', { username: 'test.user' }).length);
});

test('access token: round trip, tamper, expiry, wrong alg', () => {
  const now = Date.parse('2026-03-01T00:00:00Z');
  const { token, expiresIn } = signAccessToken({ sub: 'USR-0001', sid: 'sid-1' }, { secret: SECRET, ttlSeconds: 900, now });
  assert.equal(expiresIn, 900);
  assert.equal(verifyAccessToken(token, { secret: SECRET, now }).sub, 'USR-0001');
  assert.equal(verifyAccessToken(token, { secret: `${SECRET}x`, now }), null);
  assert.equal(verifyAccessToken(token, { secret: SECRET, now: now + 931 * 1000 }), null);
  const [, p, s] = token.split('.');
  const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(verifyAccessToken(`${none}.${p}.${s}`, { secret: SECRET, now }), null);
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 'USR-9999' })).toString('base64url');
  assert.equal(verifyAccessToken(`${token.split('.')[0]}.${forged}.${s}`, { secret: SECRET, now }), null);
  assert.equal(verifyAccessToken('not.a.token', { secret: SECRET, now }), null);
  assert.equal(verifyAccessToken(undefined, { secret: SECRET, now }), null);
});

test('refresh token: random and stored only as a keyed hash', () => {
  const t = newRefreshToken();
  assert.equal(t.length, 43);
  assert.notEqual(newRefreshToken(), t);
  const h = hashRefreshToken(t, SECRET);
  assert.notEqual(h, t);
  assert.equal(hashRefreshToken(t, SECRET), h);
});

test('cookies parse', () => {
  assert.deepEqual(parseCookies('a=1; otms_rt=x.y; bad; c=%20'), { a: '1', otms_rt: 'x.y', c: ' ' });
});

test('roles: permissions per role', () => {
  assert.equal(normalizeRole('super admin'), 'SUPER_ADMIN');
  assert.equal(normalizeRole('nonsense'), null);
  assert.equal(hasPermission('SUPER_ADMIN', 'users:manage'), true);
  assert.equal(hasPermission('MANAGER', 'trips:delete'), true);
  assert.equal(hasPermission('MANAGER', 'users:manage'), false);
  assert.equal(hasPermission('SUPERVISOR', 'trips:approve'), true);
  assert.equal(hasPermission('SUPERVISOR', 'trips:delete'), false);
  assert.equal(hasPermission('OPERATOR', 'trips:create'), true);
  assert.equal(hasPermission('OPERATOR', 'trips:approve'), false);
  assert.equal(hasPermission('OPERATOR', 'vehicles:update'), false);
  assert.equal(hasPermission('VIEWER', 'reports:read'), false); // cost reports: Super Admin and Admin only
  assert.equal(hasPermission('MANAGER', 'reports:read'), false);
  assert.equal(hasPermission('ADMIN', 'reports:read'), true);
  assert.equal(hasPermission('ADMIN', 'users:manage'), true); // 31 Dec 2026: Admin adds and edits users (not Super Admins)
  assert.equal(hasPermission('VIEWER', 'fuel:create'), false);
  assert.equal(hasPermission(null, 'dashboard:read'), false);
  assert.deepEqual(permissionsFor('nope'), []);
  for (const [code, r] of Object.entries(ROLES)) assert.ok(r.label && r.permissions.length, code);
});

test('validate: rejects unknown fields, trims, checks rules', () => {
  const schema = {
    name: { type: 'string', required: true, max: 5 },
    n: { type: 'integer', min: 1 },
    pw: { type: 'string', trim: false },
  };
  assert.deepEqual(validate({ name: ' ab ', n: '3', pw: ' x ' }, schema), { name: 'ab', n: 3, pw: ' x ' });
  assert.throws(() => validate({ name: 'ab', extra: 1 }, schema), (e) => e.details.fields.extra === 'is not allowed');
  assert.throws(() => validate({}, schema), (e) => e.details.fields.name === 'is required');
  assert.throws(() => validate({ name: 'toolong' }, schema), (e) => /at most/.test(e.details.fields.name));
  assert.throws(() => validate({ name: 'a', n: 0 }, schema), (e) => /at least/.test(e.details.fields.n));
  assert.throws(() => validate([], schema), { code: 'VALIDATION_ERROR' });
});

test('google verifier: checks verified email and allowed domains', async () => {
  const make = (payload) => class { verifyIdToken() { return { getPayload: () => payload }; } };
  const cred = 'x'.repeat(30);
  const ok = createGoogleVerifier({ clientId: 'test.apps.googleusercontent.com', allowedDomains: ['example.com'], OAuth2Client: make({ email: 'A@Example.com', email_verified: true, hd: 'example.com' }) });
  assert.deepEqual(await ok(cred), { email: 'a@example.com', name: '' });
  const unverified = createGoogleVerifier({ clientId: 'c', OAuth2Client: make({ email: 'a@example.com', email_verified: false }) });
  await assert.rejects(unverified(cred), { code: 'UNAUTHORIZED' });
  const otherDomain = createGoogleVerifier({ clientId: 'c', allowedDomains: ['example.com'], OAuth2Client: make({ email: 'a@gmail.com', email_verified: true }) });
  await assert.rejects(otherDomain(cred), { code: 'UNAUTHORIZED' });
  const throws = createGoogleVerifier({ clientId: 'c', OAuth2Client: class { verifyIdToken() { throw new Error('bad'); } } });
  await assert.rejects(throws(cred), { code: 'UNAUTHORIZED' });
  assert.equal(createGoogleVerifier({ clientId: '' }), null);
});

test('Google ID token checked with Web Crypto (works on Cloudflare): signature, audience, issuer, expiry', async () => {
  const { createWebCryptoClient } = require('../src/auth/google');
  const { generateKeyPairSync, sign } = require('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const NOW = Date.UTC(2026, 11, 30, 5, 0, 0);
  const t = NOW / 1000;
  const tok = (claims, kid = 'k1', key = privateKey) => {
    const head = b64({ alg: 'RS256', kid, typ: 'JWT' }); const body = b64(claims);
    return `${head}.${body}.${sign('sha256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
  };
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return { ok: true, headers: new Headers({ 'cache-control': 'public, max-age=20000' }), json: async () => ({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }] }) }; };
  const CID = 'test-client.apps.googleusercontent.com';
  const good = { aud: CID, iss: 'https://accounts.google.com', exp: t + 3600, iat: t - 10, email: 'a@example.com', email_verified: true };
  const c = createWebCryptoClient(CID, { fetchImpl, now: () => NOW });
  assert.equal((await c.verifyIdToken({ idToken: tok(good) })).getPayload().email, 'a@example.com');
  await c.verifyIdToken({ idToken: tok(good) });
  assert.equal(fetches, 1, 'keys are kept between sign-ins');
  await assert.rejects(c.verifyIdToken({ idToken: tok({ ...good, aud: 'other.apps.googleusercontent.com' }) }), /audience/);
  await assert.rejects(c.verifyIdToken({ idToken: tok({ ...good, iss: 'evil.example.com' }) }), /issuer/);
  await assert.rejects(c.verifyIdToken({ idToken: tok({ ...good, exp: t - 3600 }) }), /expired/);
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(c.verifyIdToken({ idToken: tok(good, 'k1', other) }), /signature/);
  await assert.rejects(c.verifyIdToken({ idToken: tok(good, 'unknown-kid') }), /unknown Google key/);
  // The full verifier on top of it: an active-user email comes back in lower case.
  const v = createGoogleVerifier({ clientId: CID, fetchImpl, now: () => NOW });
  assert.deepEqual(await v(tok({ ...good, email: 'A@Example.com' })), { email: 'a@example.com', name: '' });
});
