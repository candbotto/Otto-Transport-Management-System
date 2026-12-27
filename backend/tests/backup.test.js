'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createBackupService, memoryStore, tabNames } = require('../src/modules/storage/backup.service');

const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];

test('daily backup: every main-sheet tab (no password data), restorable, 30 days kept', async () => {
  const client = createFakeSheets({ Vehicle_Master: [W('vehicles'), ['VEH-0001', 'TEST 01 A 0001']], Fuel_Transactions: [W('fuel'), ['FUL-1', '2026-12-01']] });
  const store = memoryStore();
  let day = 1;
  const svc = createBackupService({ client, store, clock: () => new Date(Date.UTC(2026, 10, day, 18, 0)) }); // 23:30 IST
  const m = await svc.run();
  assert.equal(m.tabs, 2, 'missing tabs are skipped');
  assert.equal(m.rows, 2);
  assert.ok(!tabNames().includes('Credentials') && !tabNames().includes('Sessions'), 'password and session data never copied');
  const b = await svc.get(m.date);
  assert.deepEqual(b.tabs.Vehicle_Master[1], ['VEH-0001', 'TEST 01 A 0001']);
  // 35 nights → only the newest 30 kept; a second run on the same day replaces it.
  for (day = 2; day <= 30; day += 1) await svc.run();
  for (day = 1; day <= 5; day += 1) await svc.run(); // Dec 1–5
  const list = await svc.list();
  assert.equal(list.length, 30);
  assert.equal(list[0].date > list[29].date, true);
  assert.equal([...store._map.keys()].filter((k) => k.startsWith('backup-meta:')).length, 30);
  assert.equal([...store._map.keys()].filter((k) => k.startsWith('backup-data:')).length, 30, 'old pieces removed too');
});

test('backup is off where there is no server storage', async () => {
  const svc = createBackupService({ client: createFakeSheets({}), store: null });
  assert.equal(svc.enabled, false);
  assert.deepEqual(await svc.list(), []);
});
