'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createTrackingService } = require('../src/modules/reports/tracking.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-29T05:00:00Z');
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = vals.Is_Deleted || 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001', Vehicle_Type: 'Bus', Status: 'Active' }), row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 0002', Vehicle_Type: 'Bus', Status: 'Active' })],
    Trip_Transactions: [W('trips'),
      row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-11-10', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001' }),
      row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-11-10', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001' }), // same ID twice – counted once
      row('trips', { Trip_ID: 'TRP-2', Trip_Date: '2026-12-02', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001' }), // outside November
      row('trips', { Trip_ID: 'TRP-3', Trip_Date: '2026-11-11', Vehicle_ID: 'VEH-9001', Is_Deleted: 'TRUE' })], // deleted
    Fuel_Transactions: [W('fuel'), row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-11-11', Vehicle_ID: 'VEH-9002', Total_Amount: 5000 })],
    Maintenance_Transactions: [W('maintenance'),
      row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-11-12', Vehicle_ID: 'VEH-9001', Total_Amount: 2000, Approval_Status: 'Approved', Approved_By: 'USR-1' }),
      row('maintenance', { Maintenance_ID: 'MNT-2', Maintenance_Date: '2026-11-13', Vehicle_ID: 'VEH-9001', Total_Amount: 900, Work_Category: 'Battery', Approval_Status: 'Rejected', Approved_By: 'USR-1', Approved_At: '2026-11-20', Approval_Comment: 'Wrong bill' }),
      row('maintenance', { Maintenance_ID: 'MNT-3', Maintenance_Date: '2026-11-14', Vehicle_ID: 'VEH-9001', Total_Amount: 100, Approval_Status: 'Pending' })],
    FASTag_Transactions: [W('fastag')],
    Food_Allowance: [W('food'), row('food', { Food_ID: 'FOD-1', Allowance_Date: '2026-11-10', Vehicle_ID: 'VEH-9002', Allowance_Amount: 300 }), row('food', { Food_ID: 'FOD-2', Allowance_Date: '2026-11-10', Allowance_Amount: 300 })],
    OT_Transactions: [W('overtime')],
    Cleaning_Transactions: [W('cleaning')],
    Monthly_Bills: [W('bills'),
      row('bills', { Bill_ID: 'BIL-1', Module: 'maintenance', Month: '2026-11', Stage: 'Approved', L1_By: 'USR-1', L3_By: 'USR-3', L3_At: '2026-12-05' }),
      row('bills', { Bill_ID: 'BIL-2', Module: 'food', Month: '2026-11', Stage: 'Rejected', Rejected_By: 'USR-3', Rejected_At: '2026-12-06', Reject_Reason: 'Missing passes' })],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return createTrackingService({ db, clock: () => NOW });
}

test('entry tracking: vehicle-wise counts, latest status, no duplicates, period respected', async () => {
  const s = setup();
  const r = await s.summary({ from: '2026-11-01', to: '2026-11-30' });
  const a = r.vehicles.find((v) => v.vehicleNo === 'TEST 0001');
  assert.equal(a.total, 4); // TRP-1 once, MNT-1, MNT-2, MNT-3 (TRP-2 is December, TRP-3 deleted)
  assert.deepEqual(a.modules, { trips: 1, maintenance: 2, tyres: 1, fuel: 0, food: 0 });
  assert.deepEqual([a.Approved, a.Rejected, a.Pending, a['Not in approval']], [1, 1, 1, 1]);
  assert.equal(a.approvedPct, 33.33);
  const b = r.vehicles.find((v) => v.vehicleNo === 'TEST 0002');
  assert.deepEqual([b.total, b.Rejected, b['Not in approval']], [2, 1, 1]); // food bill sent back; fuel has no approval
  assert.equal(r.noVehicle, 1); // FOD-2 has no vehicle
  assert.deepEqual(r.modules.map((m) => m.key), ['trips', 'fuel', 'maintenance', 'food', 'tyres']); // only modules with entries
});

test('entry tracking: one vehicle in detail, with approver and reason', async () => {
  const s = setup();
  const r = await s.vehicle({ vehicle: 'VEH-9001', from: '2026-11-01', to: '2026-11-30' });
  const mnt1 = r.rows.find((x) => x.id === 'MNT-1');
  assert.deepEqual([mnt1.status, mnt1.by, mnt1.at, mnt1.amount], ['Approved', 'USR-3', '2026-12-05', 2000]);
  const mnt2 = r.rows.find((x) => x.id === 'MNT-2');
  assert.deepEqual([mnt2.moduleName, mnt2.status, mnt2.reason], ['Battery / tyre', 'Rejected', 'Wrong bill']);
  assert.equal(r.rows.find((x) => x.id === 'MNT-3').note, 'Job card waiting for approval');
  const dec = await s.summary({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(dec.vehicles.length, 1); // only TRP-2
});

test('entry tracking: entries up to Nov 2026 with no monthly bill count as approved', async () => {
  const s = setup();
  const r = await s.vehicle({ vehicle: 'VEH-9001', from: '2026-11-01', to: '2026-11-30' });
  assert.equal(r.rows.find((x) => x.id === 'MNT-1').status, 'Approved'); // real bill BIL-1 still decides
  const tracking = require('../src/modules/reports/tracking.service');
  assert.equal(tracking.BILLS_FROM, '2026-12');
});

// 30 Dec 2026 (audit priority 3): cost reports warn when a module is not fully entered.
test('entry status: missing and partly entered modules for a period', async () => {
  const svc = setup();
  const dec = await svc.entryStatus({ from: '2026-12-01', to: '2026-12-31' });
  const by = Object.fromEntries(dec.gaps.map((g) => [g.module, g]));
  assert.deepEqual([by.trips.status, by.trips.last], ['partial', '2026-12-02']); // last trip 2 Dec, today 29 Dec
  assert.deepEqual([by.fuel.status, by.fuel.last], ['missing', '2026-11-11']);
  assert.equal(by.maintenance.status, 'missing');
  assert.equal(by.fastag, undefined); // never used → nothing to say
  const only = await svc.entryStatus({ from: '2026-12-01', to: '2026-12-31', modules: 'fuel' });
  assert.deepEqual(only.gaps.map((g) => g.module), ['fuel']);
  const early = await svc.entryStatus({ from: '2026-11-01', to: '2026-11-14' });
  assert.equal(early.gaps.find((g) => g.module === 'maintenance'), undefined); // last bill 14 Nov = end of period
});
