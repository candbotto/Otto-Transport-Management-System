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
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-1', Driver_Name: 'TESTRAJA S' }), row('drivers', { Driver_ID: 'DRV-2', Driver_Name: 'TESTKUMARAN M', Status: 'Active' })],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-1', Vehicle_No: 'TN 99 Z 0001', Capacity: 40 })],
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

test('clean-up: sure / likely / not-in-master suggestions; links approved names with the master spelling; fuel and locked months kept', async () => {
  const { db, svc } = setup();
  const s = await svc.scan();
  const g = (k) => s.data.find((x) => x.key === k);
  assert.deepEqual(g('driver|S TESTRAJA').suggestion, { id: 'DRV-1', name: 'TESTRAJA S', how: 'sure', sure: true });
  assert.equal(g('driver|S TESTRAJA').rows, 3, 'two trips + one fuel');
  assert.equal(g('driver|S TESTRAJA').kept, 1, 'the fuel row is kept unless Fuel is included');
  assert.equal(g('driver|TESTKUMARAN').suggestion.how, 'likely', 'a bare name of one master is likely, not sure');
  assert.equal(g('driver|TESTSTRANGER').suggestion, null);
  assert.equal(g('vehicle|TN99Z0001').suggestion.id, 'VEH-1');
  assert.equal(g('vehicle|TN99Z0002').suggestion, null);
  assert.equal((await svc.scan({ fuel: '1' })).data.find((x) => x.key === 'driver|S TESTRAJA').kept, 0, 'with Fuel included nothing is kept');

  const out = await svc.link({ links: [{ key: 'driver|S TESTRAJA', id: 'DRV-1' }, { key: 'vehicle|TN99Z0001', id: 'VEH-1' }] }, { userId: 'USR-AD' });
  assert.deepEqual(out.tabs.Trips, { linked: 2, kept: 1 }, 'TRP-1 and TRP-2 get IDs; TRP-3 is in locked October');
  const trips = await db.repo('trips').findAll();
  const t = (id) => trips.find((r) => r.Trip_ID === id);
  assert.equal(t('TRP-1').Driver_ID, 'DRV-1'); assert.equal(t('TRP-1').Vehicle_ID, 'VEH-1');
  assert.equal(t('TRP-1').Driver_Name, 'TESTRAJA S', 'the master spelling is written');
  assert.equal(t('TRP-2').Driver_ID, '', 'TESTKUMARAN was not approved'); assert.equal(t('TRP-2').Vehicle_ID, 'VEH-1');
  assert.equal(t('TRP-3').Driver_ID, '', 'locked month untouched');
  assert.equal((await db.repo('fuel').findAll())[0].Driver_ID, '', 'fuel untouched');
  await assert.rejects(() => svc.link({ links: [{ key: 'driver|TESTSTRANGER', id: 'DRV-404' }] }), /pick a driver/);

  // Fuel only when included, and then only names and IDs.
  await svc.link({ links: [{ key: 'driver|S TESTRAJA', id: 'DRV-1' }], includeFuel: true }, { userId: 'USR-AD' });
  const fuel = (await db.repo('fuel').findAll())[0];
  assert.equal(fuel.Driver_ID, 'DRV-1'); assert.equal(fuel.Total_Amount, 100);

  // A driver who left: added as Inactive, then linked; keeping the typed name when asked.
  const left = await svc.addDriver({ name: 'teststranger', type: 'Bus' }, { userId: 'USR-AD' });
  assert.equal((await db.repo('drivers').findAll()).find((d) => d.Driver_ID === left.id).Status, 'Inactive');
  await assert.rejects(() => svc.addDriver({ name: 'TESTRAJA S' }), /already in the Driver Master/);
  await svc.link({ links: [{ key: 'driver|TESTSTRANGER', id: left.id }], useMasterName: false }, { userId: 'USR-AD' });
  assert.equal((await db.repo('trips').findAll()).find((r) => r.Trip_ID === 'TRP-4').Driver_ID, left.id);
});

test('clean-up fills: seating capacity from the vehicle, only empty cells', async () => {
  const { db, svc } = setup();
  await svc.link({ links: [{ key: 'vehicle|TN99Z0001', id: 'VEH-1' }] }, { userId: 'USR-AD' });
  const s = await svc.scan();
  const f = s.fills.find((x) => x.key === 'trip-capacity');
  assert.equal(f.rows, 3, 'three trips of TN 99 Z 0001 have no capacity');
  const r = await svc.fill({ key: 'trip-capacity' }, { userId: 'USR-AD' });
  assert.deepEqual([r.linked, r.kept], [2, 1], 'TRP-3 is in locked October and is kept');
  assert.equal((await db.repo('trips').findAll()).find((x) => x.Trip_ID === 'TRP-1').Seating_Capacity, 40);
});

test('clean-up fills: old two-digit-year trip dates; fuel driver from that vehicle\'s trip that day', async () => {
  const { db, svc } = setup();
  await db.repo('trips').insert({ Trip_Date: '6/8/22', Vehicle_No: 'TN 99 Z 0001', Driver_Name: 'TESTRAJA S', Total_KM: 5 }, { userId: 'T' }).catch(() => null);
  const s = await svc.scan();
  const dates = s.fills.find((x) => x.key === 'trip-dates');
  if (dates) {
    await svc.fill({ key: 'trip-dates' }, { userId: 'USR-AD' });
    assert.ok((await db.repo('trips').findAll()).some((r) => r.Trip_Date === '06-08-2022'));
  }
  // fuel without a driver: TRP-1 (TN 99 Z 0001, 3 Nov 2026) is driven by DRV-1 once linked
  await svc.link({ links: [{ key: 'driver|S TESTRAJA', id: 'DRV-1' }, { key: 'vehicle|TN99Z0001', id: 'VEH-1' }] }, { userId: 'USR-AD' });
  await db.repo('fuel').insert({ Transaction_Date: '2026-11-03', Vehicle_No: 'TN 99 Z 0001', Vehicle_ID: 'VEH-1', Total_Amount: 50 }, { userId: 'T' });
  const f = (await svc.scan()).fills.find((x) => x.key === 'fuel-driver');
  assert.equal(f.rows, 1);
  await svc.fill({ key: 'fuel-driver' }, { userId: 'USR-AD' });
  const row = (await db.repo('fuel').findAll()).find((r) => Number(r.Total_Amount) === 50);
  assert.deepEqual([row.Driver_ID, row.Driver_Name, Number(row.Total_Amount)], ['DRV-1', 'TESTRAJA S', 50]);
});

test('clean-up: fuel entries with no driver – Likely suggestion per vehicle and month, filled only when approved', async () => {
  const { db, svc } = setup();
  await svc.link({ links: [{ key: 'vehicle|TN99Z0001', id: 'VEH-1' }], includeFuel: true }, { userId: 'USR-AD' });
  await svc.link({ links: [{ key: 'driver|S TESTRAJA', id: 'DRV-1' }], includeFuel: true }, { userId: 'USR-AD' });
  // FUL-1 (Nov 2025, TESTRAJA) is named; add two Nov 2025 fuel fills of the same vehicle with no driver
  for (const amt of [60, 70]) await db.repo('fuel').insert({ Transaction_Date: '2025-11-10', Vehicle_ID: 'VEH-1', Vehicle_No: 'TN 99 Z 0001', Total_Amount: amt }, { userId: 'T' });
  const g = (await svc.scan()).fuelNoDriver.find((x) => x.month === '2025-11');
  assert.equal(g.rows, 2);
  assert.equal(g.suggestion.id, 'DRV-1');
  assert.match(g.suggestion.share, /1 of 1 named entries, that month/);
  await assert.rejects(() => svc.fuelDrivers({ items: [{ key: g.key, id: 'DRV-404' }] }), /pick a driver/);
  const r = await svc.fuelDrivers({ items: [{ key: g.key, id: 'DRV-1' }] }, { userId: 'USR-AD' });
  assert.equal(r.linked, 2);
  const rows = (await db.repo('fuel').findAll()).filter((x) => [60, 70].includes(Number(x.Total_Amount)));
  assert.deepEqual(rows.map((x) => x.Driver_Name), ['TESTRAJA S', 'TESTRAJA S']);
  assert.deepEqual(rows.map((x) => Number(x.Total_Amount)), [60, 70], 'amounts untouched');
});
