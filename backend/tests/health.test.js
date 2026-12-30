'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHealth } = require('../src/services/health.service');
const { memoryStore } = require('../src/modules/storage/backup.service');
const { createLogger, onProblem } = require('../src/utils/logger');

test('system health: counts errors and Google limits, ignores normal 4xx, times answers, daily check, survives restart', async () => {
  const store = memoryStore();
  let now = new Date('2026-12-27T04:00:00Z');
  const h = createHealth({ store, clock: () => now });
  const off = onProblem((l, m, meta) => h.record(l, m, meta));
  const log = createLogger({ write: () => {} });
  log.warn('request.rejected', { status: 401, path: '/api/v1/auth/login' });   // wrong password: normal
  log.warn('sheets.retry', { status: 429, code: 429 });                           // Google limit
  log.error('request.failed', { method: 'POST', path: '/api/v1/duty-plan/save', status: 500, error: { name: 'TypeError', message: 'clock is not a function' } });
  log.info('server.started', {});
  for (const ms of [120, 200, 250, 3000]) h.request(ms, 200);
  const s = await h.summary();
  assert.deepEqual([s.last24.errors, s.last24.limits, s.last24.requests, s.last24.slow], [1, 1, 4, 1]);
  assert.equal(s.recent.length, 1);
  assert.match(s.recent[0].detail, /clock is not a function/);
  const d = await h.check({ lastBackupAt: null });
  assert.equal(d.ok, false);
  assert.ok(d.issues.some((x) => /server error/.test(x)) && d.issues.some((x) => /backup/.test(x)));
  await h.flush();
  off();
  // After a restart the history is still there; 25 hours later it has rolled off.
  const h2 = createHealth({ store, clock: () => now });
  assert.equal((await h2.summary()).last24.errors, 1);
  now = new Date(now.getTime() + 25 * 3600000);
  h2.request(100, 200);
  assert.equal((await h2.summary()).last24.errors, 0);
  const ok = await h2.check({ lastBackupAt: new Date(now.getTime() - 3600000).toISOString() });
  assert.equal(ok.ok, true);
});

test('time per screen: IDs, dates and numbers grouped; slowest first; only the last 24 hours', async () => {
  let now = new Date('2026-12-30T05:00:00Z');
  const h = createHealth({ clock: () => now });
  for (const ms of [100, 200, 300]) h.request(ms, 200, 'GET', '/api/v1/trips?from=2026-12-01');
  h.request(4000, 200, 'GET', '/api/v1/reports/mis-pack?month=2026-11');
  h.request(50, 200, 'PATCH', '/api/v1/trips/TRP-120094');
  h.request(60, 200, 'PATCH', '/api/v1/trips/TRP-120095');
  h.request(70, 200, 'GET', '/api/v1/cleaning/summary/2026-11');
  h.request(5, 200, 'GET', '/index.html'); // not the API: ignored
  const s = await h.summary();
  assert.equal(s.routes[0].route, 'GET /api/v1/reports/mis-pack');
  assert.deepEqual(s.routes.find((r) => r.route === 'GET /api/v1/trips'), { route: 'GET /api/v1/trips', count: 3, p50: 200, p95: 300, max: 300 });
  assert.equal(s.routes.find((r) => r.route === 'PATCH /api/v1/trips/:id').count, 2);
  assert.ok(s.routes.find((r) => r.route === 'GET /api/v1/cleaning/summary/:date'));
  assert.equal(s.routes.length, 4);
  now = new Date('2026-12-31T06:00:00Z');
  assert.equal((await h.summary()).routes.length, 0, 'older than 24 hours: gone');
});
