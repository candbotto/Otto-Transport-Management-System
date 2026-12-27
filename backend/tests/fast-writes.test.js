'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');

// Fast writes (Cloudflare, 27 Dec 2026): counters in memory, history lines after the reply, background session writes.
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];

function setup(fastWrites) {
  const client = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Vehicle_Master: [W('vehicles')], Sessions: [W('sessions')],
  });
  const calls = [];
  for (const m of ['getValues', 'appendRow', 'appendRows', 'updateRange']) {
    const f = client[m].bind(client);
    client[m] = async (...a) => { calls.push(`${m} ${String(a[0]).split('!')[0]}`); await new Promise((r) => setTimeout(r, /Audit_Log/.test(String(a[0])) ? 80 : 5)); return f(...a); };
  }
  const db = createDb({ client, authClient: client, fastWrites });
  return { db, client, calls };
}

test('fast writes: a save waits only for its own row; IDs never repeat; every history line is written', async () => {
  const { db, client, calls } = setup(true);
  const repo = db.repo('vehicles');
  await repo.findAll();
  await repo.insert({ Vehicle_No: 'TEST 01 A 0001', Vehicle_Type: 'Bus' }, { userId: 'TEST' }); // first: reads the counter
  await db.flush();
  calls.length = 0;
  const saved = [];
  for (let i = 2; i <= 6; i += 1) saved.push(await repo.insert({ Vehicle_No: `TEST 01 A 000${i}`, Vehicle_Type: 'Bus' }, { userId: 'TEST' }));
  // While saving, no Counters read: one append per row (counter and history writes run after).
  assert.equal(calls.filter((c) => c.startsWith('getValues Counters')).length, 0);
  await db.flush();
  const ids = (await client.getValues("'Vehicle_Master'!A:A")).slice(1).map((r) => r[0]);
  assert.equal(new Set(ids).size, 6, 'no duplicate IDs');
  assert.deepEqual(saved.map((s) => s.Vehicle_ID), ['VEH-0002', 'VEH-0003', 'VEH-0004', 'VEH-0005', 'VEH-0006'].map((x) => x.replace(/\d+$/, (n) => n.padStart(getTab('vehicles').idPad, '0'))));
  const counter = (await client.getValues("'Counters'!A:E")).find((r) => r[0] === 'vehicles');
  assert.equal(Number(counter[2]), 7, 'counter written after the saves');
  const log = (await client.getValues("'Audit_Log'!A:I")).slice(1);
  assert.equal(log.filter((r) => r[3] === 'CREATE').length, 6, 'all history lines written');
  // The save returns before its (slow, 80 ms) history line is written.
  const t0 = Date.now();
  await repo.insert({ Vehicle_No: 'TEST 01 A 0007', Vehicle_Type: 'Bus' }, { userId: 'TEST' });
  assert.ok(Date.now() - t0 < 60, `save took ${Date.now() - t0} ms`);
  await db.flush();
  assert.equal((await client.getValues("'Audit_Log'!A:I")).slice(1).filter((r) => r[3] === 'CREATE').length, 7);
});

test('fast writes: a row typed into the sheet with a higher ID never gets its ID reused', async () => {
  const { db, client } = setup(true);
  const repo = db.repo('vehicles');
  await repo.insert({ Vehicle_No: 'TEST 01 A 0001', Vehicle_Type: 'Bus' }, { userId: 'TEST' });
  await db.flush();
  const h = W('vehicles'); const row = h.map(() => '');
  row[h.indexOf('Vehicle_ID')] = `VEH-${'50'.padStart(getTab('vehicles').idPad, '0')}`; row[h.indexOf('Vehicle_No')] = 'TEST BY HAND'; row[h.indexOf('Version')] = 1; row[h.indexOf('Is_Deleted')] = 'FALSE';
  await client.appendRow('Vehicle_Master', row);
  await repo.reload();
  const next = await repo.insert({ Vehicle_No: 'TEST 01 A 0002', Vehicle_Type: 'Bus' }, { userId: 'TEST' });
  assert.equal(Number(next.Vehicle_ID.split('-')[1]), 51);
});

test('fast writes: background session update changes the kept copy at once and the sheet right after', async () => {
  const { db, client } = setup(true);
  const sessions = db.repo('sessions');
  const s = await sessions.insert({ User_ID: 'USR-TEST', Token_Hash: 'a', Expires_At: '2027-01-01T00:00:00+05:30' }, { userId: 'TEST' });
  const id = s[getTab('sessions').idColumn];
  const after = await sessions.update(id, { Token_Hash: 'b', Previous_Token_Hash: 'a' }, { userId: 'TEST', expectedVersion: 1, background: true });
  assert.equal(after.Version, 2);
  assert.equal((await sessions.findById(id)).Token_Hash, 'b', 'kept copy changed at once');
  await assert.rejects(() => sessions.update(id, { Token_Hash: 'c' }, { userId: 'TEST', expectedVersion: 1, background: true }), /changed|Conflict/i);
  await db.flush();
  const rows = await client.getValues("'Sessions'!A:Z");
  const hdr = rows[0]; const r = rows.find((x) => x[0] === id);
  assert.equal(r[hdr.indexOf('Token_Hash')], 'b', 'sheet written after');
});

test('normal mode is unchanged: history line written before the save returns', async () => {
  const { db, client } = setup(false);
  await db.repo('vehicles').insert({ Vehicle_No: 'TEST 01 A 0001', Vehicle_Type: 'Bus' }, { userId: 'TEST' });
  assert.equal((await client.getValues("'Audit_Log'!A:I")).length, 2);
});
