'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// HTTP-level tests need the npm dependencies (express etc.). They run in CI
// and locally after `npm install`; elsewhere they are skipped.
let createApp;
try {
  ({ createApp } = require('../src/app'));
} catch {
  createApp = null;
}
const skip = createApp ? false : 'dependencies not installed (run npm install)';

const config = { corsOrigins: ['https://otms-test.example.com'] };
const silent = { debug() {}, info() {}, warn() {}, error() {} };

async function withServer(fn) {
  const app = createApp({ config, db: {}, logger: silent });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise((r) => server.close(r)); }
}

test('GET /api/v1/health returns ok with security headers', { skip }, async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/v1/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.status, 'ok');
    assert.ok(res.headers.get('x-request-id'));
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('unknown endpoint returns the standard 404 shape', { skip }, async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/v1/nope`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.ok(body.error.requestId);
  });
});

test('CORS allows the configured origin only', { skip }, async () => {
  await withServer(async (base) => {
    const ok = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://otms-test.example.com' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://otms-test.example.com');
    const bad = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(bad.status, 403);
    assert.equal((await bad.json()).error.code, 'FORBIDDEN_ORIGIN');
  });
});

test('invalid JSON body is rejected cleanly', { skip }, async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/v1/health`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_JSON');
  });
});
