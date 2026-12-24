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

// ---- speed: compressed replies, kept results, shared read-only rows ----
const zlib = require('zlib');
const { compressReplies } = require('../src/middleware/compress');
const { remember, keepRows } = require('../src/db/remember');

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200, sent: null,
    getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
    type: (t) => { headers['content-type'] = t; return res; }, vary: (v) => { headers.vary = v; },
    send: (b) => { res.sent = b; return res; }, headers,
  };
  return res;
}
const until = (f) => new Promise((resolve) => { const t = setInterval(() => { if (f()) { clearInterval(t); resolve(); } }, 2); });

test('compression: big replies are gzipped and unpack to the same text; small ones and non-gzip browsers are untouched', async () => {
  const mw = compressReplies();
  const big = JSON.stringify({ data: Array.from({ length: 200 }, (_, i) => ({ id: i, text: 'same text again' })) });
  const res = mockRes(); res.setHeader('Content-Type', 'application/json; charset=utf-8');
  mw({ headers: { 'accept-encoding': 'gzip, deflate, br' }, method: 'GET' }, res, () => {});
  res.send(big);
  await until(() => res.sent);
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers.vary, 'Accept-Encoding');
  assert.ok(res.sent.length < big.length / 3);
  assert.equal(zlib.gunzipSync(res.sent).toString('utf8'), big);

  const small = mockRes();
  mw({ headers: { 'accept-encoding': 'gzip' }, method: 'GET' }, small, () => {});
  small.send('{"ok":true}');
  assert.equal(small.sent, '{"ok":true}');
  assert.equal(small.headers['content-encoding'], undefined);

  const plain = mockRes();
  mw({ headers: {}, method: 'GET' }, plain, () => {});
  plain.send(big);
  assert.equal(plain.sent, big);
});

test('kept results: same answer reused until data changes, a new day, or Refresh; downloads never kept', async () => {
  const cache = new TtlCache({ ttlMs: 60000 });
  const results = new TtlCache({ ttlMs: 60000 });
  let day = '2026-12-24T06:00:00Z';
  let runs = 0;
  const list = remember({ cache, results, clock: () => new Date(day) }, 'x.list', async (q) => { runs += 1; return { page: q.page, rows: [{ a: runs }] }; });
  const a = await list({ page: '1' });
  const b = await list({ page: '1' });
  assert.equal(runs, 1);
  assert.equal(a, b);
  assert.throws(() => { a.rows[0].a = 9; }, TypeError); // shared answers can't be altered
  await list({ page: '2' });
  assert.equal(runs, 2); // other query, own answer
  cache.bump(false); // a tab read again from the sheet
  await list({ page: '1' });
  assert.equal(runs, 3);
  day = '2026-12-25T06:00:00Z'; // "today" moved on
  await list({ page: '1' });
  assert.equal(runs, 4);
  cache.clear(); // Refresh
  await list({ page: '1' });
  assert.equal(runs, 5);
  await list({ export: '1' }); await list({ export: '1' });
  assert.equal(runs, 7);
});

test('kept results: an answer worked out while a save happened is not kept', async () => {
  const cache = new TtlCache({ ttlMs: 60000 });
  const results = new TtlCache({ ttlMs: 60000 });
  let runs = 0;
  const list = remember({ cache, results }, 'x.list', async () => { runs += 1; if (runs === 1) cache.bump(true); return { n: runs }; });
  await list({});
  const again = await list({});
  assert.equal(again.n, 2);
});

test('keepRows: prepared rows are reused until data changes and are read-only', async () => {
  const cache = new TtlCache({ ttlMs: 60000 });
  const db = { cache, results: new TtlCache({ ttlMs: 60000 }) };
  let runs = 0;
  const make = async () => { runs += 1; return [{ v: runs }, { v: runs }]; };
  const a = await keepRows(db, 't', make);
  const b = await keepRows(db, 't', make);
  assert.equal(runs, 1);
  assert.notEqual(a, b); // own array each time (sorting it is safe)…
  assert.equal(a[0], b[0]); // …same read-only rows
  assert.throws(() => { a[0].v = 5; }, TypeError);
  cache.bump(true);
  await keepRows(db, 't', make);
  assert.equal(runs, 2);
  assert.equal((await keepRows({}, 't', make))[0].v, 3); // no store: just computes
});
