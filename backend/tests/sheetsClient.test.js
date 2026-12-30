'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSheetsClient } = require('../src/db/sheetsClient');

// Mock of the googleapis surface we use. No network, fake credentials only.
function mockGoogle(handlers) {
  const seen = [];
  const wrap = (name) => async (params) => { seen.push([name, params]); return handlers[name](params); };
  return {
    seen,
    google: {
      auth: { JWT: class { constructor(opts) { seen.push(['auth', { email: opts.email, scopes: opts.scopes }]); } } },
      sheets: () => ({
        spreadsheets: {
          get: wrap('meta'),
          values: { get: wrap('get'), batchGet: wrap('batchGet'), append: wrap('append'), update: wrap('update') },
        },
      }),
    },
  };
}

const creds = { spreadsheetId: 'TEST_SHEET', clientEmail: 'x@test.iam.gserviceaccount.com', privateKey: 'FAKE' };
const fast = { retryOptions: { sleep: async () => {} } };

test('sends the expected requests', async () => {
  const m = mockGoogle({
    get: () => ({ data: { values: [['a']] } }),
    batchGet: () => ({ data: { valueRanges: [{ values: [['h']] }, {}] } }),
    append: () => ({ data: { updates: { updatedRange: "'T'!A5:C5" } } }),
    update: () => ({ data: {} }),
    meta: () => ({ data: { sheets: [{ properties: { title: 'T' } }] } }),
  });
  const c = createSheetsClient({ ...creds, ...fast, google: m.google });
  assert.deepEqual(await c.getValues("'T'!A:ZZ"), [['a']]);
  assert.deepEqual(await c.batchGetValues(["'T'!1:1", "'U'!1:1"]), [[['h']], []]);
  assert.deepEqual(await c.appendRow('T', ['x']), { updatedRange: "'T'!A5:C5" });
  await c.updateRange("'T'!A5:C5", [['y']]);
  assert.deepEqual(await c.getSheetTitles(), ['T']);

  const get = m.seen.find((s) => s[0] === 'get')[1];
  assert.equal(get.valueRenderOption, 'UNFORMATTED_VALUE');
  const append = m.seen.find((s) => s[0] === 'append')[1];
  assert.equal(append.valueInputOption, 'USER_ENTERED');
  assert.equal(append.insertDataOption, 'OVERWRITE');
  assert.deepEqual(m.seen[0][1].scopes, ['https://www.googleapis.com/auth/spreadsheets']);
});

test('retries rate limits, maps permission errors to a config error', async () => {
  let n = 0;
  const m = mockGoogle({
    get: () => { n += 1; if (n < 3) throw Object.assign(new Error('rate'), { code: 429 }); return { data: { values: [] } }; },
    meta: () => { throw Object.assign(new Error('denied'), { code: 403 }); },
  });
  const c = createSheetsClient({ ...creds, ...fast, google: m.google });
  assert.deepEqual(await c.getValues("'T'!A:A"), []);
  assert.equal(n, 3);
  await assert.rejects(c.getSheetTitles(), { code: 'CONFIG_ERROR' });
});

test('refuses to start without credentials', () => {
  assert.throws(() => createSheetsClient({ spreadsheetId: 'x' }), { code: 'CONFIG_ERROR' });
});

test('Google down or the network failing: retried, then a plain "try again" answer (503), never the raw error', async () => {
  // Audit Phase 5 (30 Dec 2026). Google answers 500 every time, then a network reset.
  for (const fail of [() => Promise.reject(Object.assign(new Error('backendError'), { response: { status: 500 } })),
    () => Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))]) {
    let calls = 0;
    const { google } = mockGoogle({ get: () => { calls += 1; return fail(); } });
    const client = createSheetsClient({ ...creds, ...fast, google });
    await assert.rejects(client.getValues('Trips!A:Z'), (err) => {
      assert.equal(err.status, 503); assert.equal(err.code, 'UPSTREAM_UNAVAILABLE');
      assert.match(err.message, /temporarily unavailable/); assert.doesNotMatch(err.message, /backendError|socket/);
      return true;
    });
    assert.ok(calls > 1, 'retried before giving up');
  }
});
