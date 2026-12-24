'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withRetry, isRetryable } = require('../src/db/retry');
const { KeyedLock } = require('../src/db/lock');
const { TtlCache } = require('../src/db/cache');
const { sanitizeCell } = require('../src/db/sanitize');
const { columnLetter, rowRange, firstRowOf, quoteTab } = require('../src/db/a1');
const { formatId, maxExistingNumber } = require('../src/db/idGenerator');
const { toIstIso, toIstDate } = require('../src/utils/dates');
const { redact, createLogger } = require('../src/utils/logger');
const { TABS, SYSTEM_COLUMNS } = require('../src/config/sheets.map');

test('retry: retries temporary errors, then succeeds', async () => {
  let n = 0;
  const result = await withRetry(async () => {
    n += 1;
    if (n < 3) throw Object.assign(new Error('rate'), { code: 429 });
    return 'ok';
  }, { sleep: async () => {} });
  assert.equal(result, 'ok');
  assert.equal(n, 3);
});

test('retry: does not retry permanent errors', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n += 1; throw Object.assign(new Error('x'), { code: 403 }); },
    { sleep: async () => {} }));
  assert.equal(n, 1);
  assert.equal(isRetryable({ code: 'ECONNRESET' }), true);
  assert.equal(isRetryable({ response: { status: 503 } }), true);
  assert.equal(isRetryable({ code: 400 }), false);
});

test('retry: gives up after the attempt limit', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n += 1; throw Object.assign(new Error('x'), { code: 500 }); },
    { attempts: 4, sleep: async () => {} }));
  assert.equal(n, 4);
});

test('lock: same key runs one at a time, in order', async () => {
  const lock = new KeyedLock();
  const order = [];
  let active = 0;
  const job = (i) => lock.run('tab', async () => {
    active += 1;
    assert.equal(active, 1);
    await new Promise((r) => setTimeout(r, 5 - i));
    order.push(i);
    active -= 1;
  });
  await Promise.all([0, 1, 2, 3].map(job));
  assert.deepEqual(order, [0, 1, 2, 3]);
});

test('lock: a failing job does not block the next one', async () => {
  const lock = new KeyedLock();
  await assert.rejects(lock.run('k', async () => { throw new Error('boom'); }));
  assert.equal(await lock.run('k', async () => 'next'), 'next');
});

test('cache: expires after ttl and can be invalidated', () => {
  let t = 0;
  const cache = new TtlCache({ ttlMs: 100, now: () => t });
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  t = 150;
  assert.equal(cache.get('a'), undefined);
  cache.set('b', 2);
  cache.invalidate('b');
  assert.equal(cache.get('b'), undefined);
});

test('sanitize: blocks formulas, keeps numbers and booleans', () => {
  assert.equal(sanitizeCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(sanitizeCell('+91 text'), "'+91 text");
  assert.equal(sanitizeCell('-cmd'), "'-cmd");
  assert.equal(sanitizeCell('@user'), "'@user");
  assert.equal(sanitizeCell('Normal text'), 'Normal text');
  assert.equal(sanitizeCell('21:30'), "'21:30"); // clock times stay text
  assert.equal(sanitizeCell(-12.5), -12.5);
  assert.equal(sanitizeCell(true), 'TRUE');
  assert.equal(sanitizeCell(null), '');
  assert.throws(() => sanitizeCell({}));
  assert.throws(() => sanitizeCell(Infinity));
});

test('a1 helpers', () => {
  assert.equal(columnLetter(1), 'A');
  assert.equal(columnLetter(26), 'Z');
  assert.equal(columnLetter(27), 'AA');
  assert.equal(columnLetter(702), 'ZZ');
  assert.equal(quoteTab("It's"), "'It''s'");
  assert.equal(rowRange('Trip_Transactions', 5, 24), "'Trip_Transactions'!A5:X5");
  assert.equal(firstRowOf("'Tab'!A27:R27"), 27);
});

test('ids: format and highest existing number', () => {
  assert.equal(formatId('VEH', 88, 4), 'VEH-0088');
  assert.equal(formatId('TRP', 1, 6), 'TRP-000001');
  assert.equal(maxExistingNumber(['VEH-0001', 'VEH-0087', '', 'junk', 'DRV-0999'], 'VEH'), 87);
});

test('dates: IST regardless of server timezone', () => {
  const d = new Date('2026-12-21T18:45:30Z');
  assert.equal(toIstIso(d), '2026-12-22T00:15:30+05:30');
  assert.equal(toIstDate(d), '2026-12-22');
});

test('logger: redacts secrets', () => {
  const out = redact({ user: 'a', password: 'x', nested: { GOOGLE_PRIVATE_KEY: 'k', token: 't' } });
  assert.equal(out.password, '[REDACTED]');
  assert.equal(out.nested.GOOGLE_PRIVATE_KEY, '[REDACTED]');
  assert.equal(out.nested.token, '[REDACTED]');
  const lines = [];
  createLogger({ write: (l) => lines.push(l) }).info('x', { secret: 's' });
  assert.ok(!lines[0].includes('"s"'));
});

test('sheets map: every writable tab has an ID column and unique column names', () => {
  for (const [key, def] of Object.entries(TABS)) {
    assert.equal(new Set(def.columns).size, def.columns.length, key);
    if (def.kind === 'master' || def.kind === 'transaction') {
      for (const c of SYSTEM_COLUMNS) assert.ok(!def.columns.includes(c), `${key} lists system column ${c}`);
      assert.ok(def.columns.includes(def.idColumn), key);
      if (def.idStrategy !== 'provided') assert.ok(def.idPrefix && def.idPad, key); // e.g. Cleaning_Working_Days is keyed by Month
    }
  }
});

test('cache: least recently used copies are dropped first when memory is high', () => {
  const { TtlCache } = require('../src/db/cache');
  let heap = 100;
  const c = new TtlCache({ ttlMs: 60000, maxHeapBytes: 250, heapUsed: () => heap });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  c.get('a');           // a is now the most recently used
  heap = 300;           // memory goes over the limit when d is stored
  const drop = () => { heap -= 60; };
  const realDelete = c.store.delete.bind(c.store);
  c.store.delete = (k) => { const had = c.store.has(k); const r = realDelete(k); if (had && k !== 'd') drop(); return r; };
  c.set('d', 4);
  assert.equal(c.get('b'), undefined); // least recently used went first
  assert.equal(c.get('d'), 4);
  assert.equal(c.get('a'), 1);
});
