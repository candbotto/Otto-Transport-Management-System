'use strict';

/**
 * The Cloudflare entry (src/worker-entry.js) end to end, with fake sheets: sign-in, a protected list, CORS from the
 * website, the health check and the scheduled jobs. Runs only on the built-in Express (the one Cloudflare uses):
 *   node --require ./tests/helpers/lite-preload.js --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');

let lite = false;
try { lite = typeof require('express').handleFetch === 'function' || require('express').Router === require('../src/platform/express-lite').Router; } catch { lite = false; }
const skip = lite ? false : 'runs with tests/helpers/lite-preload.js (the Cloudflare build)';

test('worker entry: health, CORS, sign-in, protected list and scheduled jobs on the Cloudflare build', { skip }, async () => {
  const { createAuthFixture } = require('./helpers/authFixture');
  const { createWorkerServer } = require('../src/worker-entry');
  const f = createAuthFixture();
  await f.addUser({ username: 'test.admin', role: 'SUPER_ADMIN', password: 'Test-pass-123' });
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const ids = { main: 'fakeMainSheet0123456789', auth: 'fakeAuthSheet0123456789' };
  const env = {
    NODE_ENV: 'production', SPREADSHEET_ID: ids.main, AUTH_SPREADSHEET_ID: ids.auth,
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'robot@fake-project.iam.gserviceaccount.com', GOOGLE_PRIVATE_KEY: pem,
    JWT_ACCESS_SECRET: 'fake-access-secret-for-tests-0123456789abcdef', JWT_REFRESH_SECRET: 'fake-refresh-secret-for-tests-0123456789abcdef',
    CORS_ORIGINS: 'https://candbotto.github.io',
  };
  const server = createWorkerServer(env, { makeClient: (id) => (id === ids.main ? f.main : f.auth) });
  const origin = 'https://candbotto.github.io';
  const call = (path, init = {}) => server.fetch(new Request(`https://otms-backend.example.workers.dev${path}`, { ...init, headers: { Origin: origin, ...(init.headers || {}) } }));

  const health = await call('/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).data.status, 'ok');
  assert.equal(health.headers.get('access-control-allow-origin'), origin);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

  const pre = await call('/api/v1/trips', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'GET' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');
  const bad = await server.fetch(new Request('https://x.workers.dev/api/v1/health', { headers: { Origin: 'https://evil.example.com' } }));
  assert.equal(bad.status, 403);

  assert.equal((await call('/api/v1/trips')).status, 401);
  const login = await call('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test.admin', password: 'Test-pass-123' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find((c) => c.startsWith('otms_rt='));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=None/);
  const token = (await login.json()).data.accessToken;
  const trips = await call('/api/v1/trips?page=1&pageSize=15', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(trips.status, 200);
  assert.deepEqual((await trips.json()).data, []);

  const refreshed = await call('/api/v1/auth/refresh', { method: 'POST', headers: { Cookie: cookie.split(';')[0], 'X-Requested-With': 'OTMS' } });
  assert.equal(refreshed.status, 200);

  await server.warm();
  // no reminder or archive sheet here; the 09:00 health check runs (27 Dec 2026)
  assert.deepEqual(await server.jobs(new Date('2026-03-01T04:30:00Z')), { health: 'all OK', state: { healthDate: '2026-03-01' } });
});

test('worker entry: Google sign-in switched on still starts on the Cloudflare build (30 Dec 2026 outage)', { skip }, async () => {
  // google-auth-library is a stub on Cloudflare: touching it threw and every request answered CONFIG_ERROR.
  const Module = require('module');
  const realLoad = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'google-auth-library') return new Proxy({}, { get() { throw new Error('google-auth-library is not available on Cloudflare'); } });
    return realLoad.call(this, request, ...rest);
  };
  try {
    const { createAuthFixture } = require('./helpers/authFixture');
    const { createWorkerServer } = require('../src/worker-entry');
    const f = createAuthFixture();
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    const ids = { main: 'fakeMainSheet0123456789', auth: 'fakeAuthSheet0123456789' };
    const env = {
      NODE_ENV: 'production', SPREADSHEET_ID: ids.main, AUTH_SPREADSHEET_ID: ids.auth,
      GOOGLE_SERVICE_ACCOUNT_EMAIL: 'robot@fake-project.iam.gserviceaccount.com', GOOGLE_PRIVATE_KEY: pem,
      JWT_ACCESS_SECRET: 'fake-access-secret-for-tests-0123456789abcdef', JWT_REFRESH_SECRET: 'fake-refresh-secret-for-tests-0123456789abcdef',
      CORS_ORIGINS: 'https://candbotto.github.io', GOOGLE_OAUTH_CLIENT_ID: 'fake-client-0123.apps.googleusercontent.com',
    };
    const server = createWorkerServer(env, { makeClient: (id) => (id === ids.main ? f.main : f.auth) });
    const call = (path) => server.fetch(new Request(`https://otms-backend.example.workers.dev${path}`, { headers: { Origin: 'https://candbotto.github.io' } }));
    assert.equal((await call('/api/v1/health')).status, 200);
    const cfg = await (await call('/api/v1/auth/config')).json();
    assert.equal(cfg.data.googleEnabled, true);
    assert.equal(cfg.data.googleClientId, 'fake-client-0123.apps.googleusercontent.com');
    assert.equal(cfg.data.adminGoogleOnly, false);
  } finally {
    Module._load = realLoad;
  }
});
