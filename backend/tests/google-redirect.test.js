'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthFixture } = require('./helpers/authFixture');
const { makeNonce, nonceOk, nonceOf } = require('../src/routes/google-redirect');

let createApp;
try { ({ createApp } = require('../src/app')); } catch { createApp = null; }
const skip = createApp ? false : 'dependencies not installed (run npm install)';
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const APP = 'https://otms-test.example.com';
const EMAIL = 'fake.admin@example.test';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (payload) => `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;

test('nonce: made by OTMS, fresh, tamper-proof', () => {
  const s = 'secret-0123456789';
  const n = makeNonce(s);
  assert.equal(nonceOk(n, s), true);
  assert.equal(nonceOk(n, 'other-secret'), false);
  assert.equal(nonceOk(makeNonce(s, Date.now() - 2 * 3600 * 1000), s), false);
  assert.equal(nonceOk(`${n.slice(0, -1)}A`, s), n.endsWith('A'));
  assert.equal(nonceOk('', s), false);
  assert.equal(nonceOf(token({ nonce: n })), n);
  assert.equal(nonceOf('not-a-token'), '');
});

async function withServer(fn) {
  const f = createAuthFixture();
  await f.addUser({ username: 'fake.admin', role: 'ADMIN', email: EMAIL });
  const googleVerify = async (cred) => {
    const p = JSON.parse(Buffer.from(cred.split('.')[1], 'base64url').toString());
    if (!p.email) throw Object.assign(new Error('bad token'), { status: 401 });
    return { email: p.email };
  };
  const app = createApp({ config: f.config, db: f.db, logger: silent, googleVerify, passwordParams: f.passwordParams, clock: f.clock });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (form) => fetch(`${base}/api/v1/auth/google/redirect`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://accounts.google.com' },
    body: new URLSearchParams(form).toString(),
  });
  try { await fn({ base, post, f }); } finally { await new Promise((r) => server.close(r)); }
}

test('Google redirect sign-in (phones): signs in, sets the cookie and goes back to OTMS', { skip }, async () => {
  await withServer(async ({ base, post }) => {
    const cfg = (await (await fetch(`${base}/api/v1/auth/config`)).json()).data;
    assert.equal(cfg.googleEnabled, true);
    assert.ok(nonceOk(cfg.googleNonce, 'test-access-secret-0123456789abcdefghij'));

    const ok = await post({ credential: token({ email: EMAIL, nonce: cfg.googleNonce }), g_csrf_token: 'x' });
    assert.equal(ok.status, 303, 'not blocked by the CORS check (form comes from accounts.google.com)');
    assert.equal(ok.headers.get('location'), `${APP}/?g=1#/`);
    const cookie = ok.headers.getSetCookie().find((c) => c.startsWith('otms_rt='));
    assert.ok(cookie && /HttpOnly/i.test(cookie), 'refresh cookie set');

    // The page then picks the session up with the normal refresh call.
    const r = await fetch(`${base}/api/v1/auth/refresh`, { method: 'POST', headers: { Origin: APP, 'X-Requested-With': 'OTMS', Cookie: cookie.split(';')[0] } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).data.user.role, 'ADMIN');
  });
});

test('Google redirect sign-in refuses tokens without a fresh OTMS nonce or for unknown people', { skip }, async () => {
  await withServer(async ({ base, post }) => {
    const cfg = (await (await fetch(`${base}/api/v1/auth/config`)).json()).data;
    const noNonce = await post({ credential: token({ email: EMAIL }) });
    assert.equal(noNonce.headers.get('location'), `${APP}/?gerr=expired#/`);
    assert.equal(noNonce.headers.getSetCookie().length, 0);
    const forged = await post({ credential: token({ email: EMAIL, nonce: makeNonce('someone-else') }) });
    assert.equal(forged.headers.get('location'), `${APP}/?gerr=expired#/`);
    const stranger = await post({ credential: token({ email: 'nobody@example.test', nonce: cfg.googleNonce }) });
    assert.equal(stranger.headers.get('location'), `${APP}/?gerr=not_registered#/`);
    // The OTMS button: Google posts the standard id_token field.
    const std = await post({ id_token: token({ email: EMAIL, nonce: cfg.googleNonce }) });
    assert.equal(std.headers.get('location'), `${APP}/?g=1#/`);
    const cancelled = await post({ error: 'access_denied' });
    assert.equal(cancelled.headers.get('location'), `${APP}/?gerr=cancelled#/`);
    const empty = await post({});
    assert.equal(empty.headers.get('location'), `${APP}/?gerr=failed#/`);
  });
});
