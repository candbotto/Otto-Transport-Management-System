'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, createVerify } = require('node:crypto');
const { google } = require('../src/platform/google-lite');
const { createSheetsClient } = require('../src/db/sheetsClient');

// A throw-away key made for this test only.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

test('google-lite: signs a valid RS256 service-account JWT, reuses the token, and calls the Sheets API like googleapis', async () => {
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body, auth: init.headers && init.headers.Authorization });
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const [h, c, s] = assertion.split('.');
      const ok = createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url'));
      const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
      assert.ok(ok, 'signature verifies');
      assert.equal(claims.iss, 'robot@fake-project.iam.gserviceaccount.com');
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets');
      return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3600 }), { status: 200 });
    }
    if (String(url).includes('Missing')) return new Response(JSON.stringify({ error: { message: 'Unable to parse range' } }), { status: 400 });
    if (String(url).includes('/values/') && (init.method || 'GET') === 'GET') return new Response(JSON.stringify({ values: [['A', 'B'], [1, 2]] }), { status: 200 });
    if (String(url).includes(':append')) return new Response(JSON.stringify({ updates: { updatedRange: "'Tab'!A5:B5" } }), { status: 200 });
    if (String(url).includes('fields=')) return new Response(JSON.stringify({ properties: { title: 'Fake' }, sheets: [{ properties: { sheetId: 7, title: 'Tab', gridProperties: { rowCount: 10, columnCount: 3 } } }] }), { status: 200 });
    return new Response('{}', { status: 200 });
  };
  try {
    const client = createSheetsClient({ spreadsheetId: 'fake-sheet-id-0123456789', clientEmail: 'robot@fake-project.iam.gserviceaccount.com', privateKey: pem, google, retryOptions: { sleep: async () => {} } });
    assert.deepEqual(await client.getValues("'Tab'!A:ZZ"), [['A', 'B'], [1, 2]]);
    assert.deepEqual(await client.appendRow('Tab', ['x', 'y']), { updatedRange: "'Tab'!A5:B5" });
    const info = await client.getSheetInfo();
    assert.deepEqual(info.sheets[0], { sheetId: 7, title: 'Tab', rows: 10, cols: 3 });
    await client.updateRange("'Tab'!A1:B1", [['h1', 'h2']]);
    await client.deleteRows(7, [{ start: 3, end: 4 }]);
    await assert.rejects(() => client.getValues("'Missing'!A:ZZ"), (e) => e.status === 400);
    assert.equal(calls.filter((c) => c.url.startsWith('https://oauth2')).length, 1); // token reused
    assert.ok(calls.filter((c) => !c.url.startsWith('https://oauth2')).every((c) => c.auth === 'Bearer fake-token'));
    const get = calls.find((c) => c.url.includes('/values/') && c.method === 'GET');
    assert.match(get.url, /valueRenderOption=UNFORMATTED_VALUE/);
    assert.match(get.url, /dateTimeRenderOption=FORMATTED_STRING/);
    const del = calls.find((c) => c.url.endsWith(':batchUpdate'));
    assert.deepEqual(JSON.parse(del.body).requests[0], { deleteDimension: { range: { sheetId: 7, dimension: 'ROWS', startIndex: 2, endIndex: 4 } } });
  } finally { global.fetch = realFetch; }
});
