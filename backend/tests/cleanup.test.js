'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createCleanupService } = require('../src/modules/cleanup/cleanup.service');

// Clearly fake drivers, vehicles and entries.
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => {
  const h = W(entity); const o = Array(h.length).fill('');
  Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; });
  o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1;
  return o;
};

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Month_Locks: [W('monthLocks'), row('monthLocks', { Lock_ID: 'LCK-1', Month: '2026-10', Status: 'Locked' })], Monthly_Bills: [W('bills')],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-1', Driver_Name: 'TESTRAJA S' }), row('drivers', { Driver_ID: 'DRV-2', Driver_Name: 'TESTKUMARAN M' })],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-1', Vehicle_No: 'TN 99 Z 0001' })],
    Trip_Transactions: [W('trips'),
      row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-11-03', Vehicle_No: 'tn99z0001', Driver_Name: 'S TESTRAJA', Total_KM: 40 }),
      row('trips', { Trip_ID: 'TRP-2', Trip_Date: '2026-11-04', Vehicle_No: 'TN 99 Z 0001', Driver_Name: 'TESTKUMARAN', Total_KM: 30 }),
      row('trips', { Trip_ID: 'TRP-3', Trip_Date: '2026-10-04', Vehicle_No: 'TN 99 Z 0001', Driver_Name: 'TESTRAJA S', Total_KM: 20 }),
      row('trips', { Trip_ID: 'TRP-4', Trip_Date: '2026-11-05', Vehicle_No: 'TN 99 Z 0002', Driver_Name: 'TESTSTRANGER', Total_KM: 10 })],
    Fuel_Transactions: [W('fuel'), row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2025-11-03', Vehicle_No: 'TN 99 Z 0001', Driver_Name: 'TESTRAJA S', Total_Amount: 100 })],
  });
  const db = createDb({ client: sheets, clock: () => new Date('2026-12-27T05:00:00Z') });
  return { db, svc: createCleanupService({ db }) };
}

test('clean-up: groups unlinked names with sure / check suggestions; links only approved names; keeps fuel and locked months', async () => {
  const { db, svc } = setup();
  const s = await svc.scan();
  const g = (k) => s.data.find((x) => x.key === k);
  assert.deepEqual(g('driver|S TESTRAJA').suggestion, { id: 'DRV-1', name: 'TESTRAJA S', sure: true });
  assert.equal(g('driver|S TESTRAJA').rows, 3, 'two trips + one fuel');
  assert.equal(g('driver|S TESTRAJA').kept, 1, 'the fuel row is never changed');
  assert.equal(g('driver|TESTKUMARAN').suggestion.sure, false, 'a bare name is only a guess');
  assert.equal(g('driver|TESTSTRANGER').suggestion, null);
  assert.equal(g('vehicle|TN99Z0001').suggestion.id, 'VEH-1');
  assert.equal(g('vehicle|TN99Z0002').suggestion, null);

  const out = await svc.link({ links: [{ key: 'driver|S TESTRAJA', id: 'DRV-1' }, { key: 'vehicle|TN99Z0001', id: 'VEH-1' }] }, { userId: 'USR-AD' });
  assert.deepEqual(out.tabs.Trips, { linked: 2, kept: 1 }, 'TRP-1 and TRP-2 get IDs; TRP-3 is in locked October');
  const trips = await db.repo('trips').findAll();
  const t = (id) => trips.find((r) => r.Trip_ID === id);
  assert.equal(t('TRP-1').Driver_ID, 'DRV-1'); assert.equal(t('TRP-1').Vehicle_ID, 'VEH-1');
  assert.equal(t('TRP-1').Driver_Name, 'S TESTRAJA', 'the typed name is not changed');
  assert.equal(t('TRP-2').Driver_ID, '', 'TESTKUMARAN was not approved'); assert.equal(t('TRP-2').Vehicle_ID, 'VEH-1');
  assert.equal(t('TRP-3').Driver_ID, '', 'locked month untouched');
  assert.equal((await db.repo('fuel').findAll())[0].Driver_ID, '', 'fuel untouched');
  await assert.rejects(() => svc.link({ links: [{ key: 'driver|TESTSTRANGER', id: 'DRV-404' }] }), /pick a driver/);
});
