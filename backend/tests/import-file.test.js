'use strict';

// 30 Dec 2026 (audit priority 2): trips and fuel bills imported from a file follow the same rules as the forms.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createTripImporter } = require('../src/modules/trips/trips.import');
const { createFuelService } = require('../src/modules/fuel/fuel.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const ctx = { userId: 'USR-TEST', requestId: 'req-test' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => {
  const h = W(entity); const o = Array(h.length).fill('');
  Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; });
  o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o;
};

function setup(extra = {}) {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Month_Locks: [W('monthLocks'), row('monthLocks', { Lock_ID: 'LCK-1', Month: '2026-10', Status: 'Locked' })],
    Monthly_Bills: [W('bills')],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 01 A 0001', Vehicle_Type: 'Bus' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE' })],
    Vendor_Master: [W('vendors'), row('vendors', { Vendor_ID: 'VEN-9001', Vendor_Name: 'TESTBUNK FUELS', Vendor_Category: 'Fuel' })],
    Trip_Transactions: [W('trips'), row('trips', { Trip_ID: 'TRP-000001', Trip_Date: '2026-12-01', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 01 A 0001', Start_KM: 1000, Closing_KM: 1040, Total_KM: 40 })],
    Fuel_Transactions: [W('fuel'), row('fuel', { Fuel_ID: 'FUL-000001', Transaction_Date: '2026-12-01', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 01 A 0001', Bunk_Vendor_Name: 'TESTBUNK', Invoice_Receipt_No: 'B100', Quantity: 10, Rate_Per_Unit: 90, Total_Amount: 900 })],
    ...extra,
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return { sheets, db };
}

const tripRow = (o) => ({ Trip_Date: '05-12-2026', Vehicle_No: 'TEST 01 A 0001', Driver_Name: 'TESTDRIVER ONE', Route_Name: 'TESTVILLE TO OTTO', Start_KM: 1040, Closing_KM: 1080, Trip_Type: 'Regular Route', Employees_Travelled: 30, ...o });

test('trips from a file: preview saves nothing; import applies the form rules', async () => {
  const { sheets, db } = setup();
  const importer = createTripImporter({ db, clock: () => NOW });
  const rows = [
    tripRow({}), // ok
    tripRow({ Start_KM: 1060, Closing_KM: 1100 }), // overlaps the row above
    tripRow({ Trip_Date: '01-12-2026', Start_KM: 1000, Closing_KM: 1040 }), // already in OTMS → skipped quietly
    tripRow({ Trip_Date: '10-10-2026', Start_KM: 500, Closing_KM: 540 }), // locked month
    tripRow({ Closing_KM: 1000 }), // closing below start
    tripRow({ Trip_Date: '30-12-2026' }), // future
    {}, // blank line
  ];
  const preview = await importer.wait(importer.start({ dryRun: true, rows, fileName: 'test.xlsx' }, ctx).id);
  assert.equal(preview.state, 'done');
  assert.equal(sheets.tabs.get('Trip_Transactions').length, 2);
  const s = preview.summary;
  assert.deepEqual([s.sourceRows, s.toImport, s.alreadyInOtms, s.overlaps, s.invalid], [6, 1, 1, 1, 3]);
  assert.equal(s.review.length, 4);
  assert.match(s.review.find((r) => r.Trip_Date === '2026-10-10').Problem, /locked/);

  const run = await importer.wait(importer.start({ dryRun: false, rows, fileName: 'test.xlsx' }, ctx).id);
  assert.equal(run.summary.imported, 1);
  const tab = sheets.tabs.get('Trip_Transactions');
  const rec = Object.fromEntries(tab[0].map((k, i) => [k, tab[2][i]]));
  assert.deepEqual([rec.Trip_Date, rec.Vehicle_ID, rec.Driver_ID, rec.Total_KM, rec.Entered_By_User_ID], ['2026-12-05', 'VEH-9001', 'DRV-9001', 40, 'USR-TEST']);
  // Running the same file again adds nothing.
  const again = await importer.wait(importer.start({ dryRun: false, rows, fileName: 'test.xlsx' }, ctx).id);
  assert.equal(again.summary.imported, 0);
});

test('trips from a file: a file without the needed columns is refused', () => {
  const { db } = setup();
  const importer = createTripImporter({ db, clock: () => NOW });
  assert.throws(() => importer.start({ rows: [{ Date: 'x', Bus: 'y' }] }, ctx), (e) => e.code === 'VALIDATION_ERROR' && /Trip_Date/.test(e.message));
  assert.throws(() => importer.start({ rows: [] }, ctx), (e) => e.code === 'VALIDATION_ERROR');
});

const fuelRow = (o) => ({ DATE: '05/12/2026', 'VEHICLE NO': 'TEST 01 A 0001', 'BUNK NAME': 'TESTBUNK', 'BILL NO': 'B200', KM: '5000', OTHERS: '', RATE: '90', LITRES: '20', AMOUNT: '1800', ...o });

test('fuel from a file: bill number, amount and locked months are checked like the form', async () => {
  const { sheets, db } = setup();
  const fuel = createFuelService({ db, clock: () => NOW });
  const rows = [
    fuelRow({}), // ok
    fuelRow({ LITRES: '10', AMOUNT: '900' }), // same bunk + bill + vehicle as the row above
    fuelRow({ 'BILL NO': 'B100', DATE: '06/12/2026' }), // bill already entered in OTMS
    fuelRow({ 'BILL NO': 'B300', AMOUNT: '5000' }), // amount ≠ rate × litres
    fuelRow({ 'BILL NO': 'B400', DATE: '10/10/2026' }), // locked month
  ];
  const preview = await fuel.importFile(rows, { dryRun: true, file: 'fuel.xlsx', ...ctx });
  assert.equal(sheets.tabs.get('Fuel_Transactions').length, 2);
  assert.deepEqual([preview.sourceRows, preview.toImport, preview.repeated, preview.invalid], [5, 1, 2, 2]);
  assert.equal(preview.review.length, 4);
  assert.ok(preview.review.some((r) => /already entered/.test(r.Problem)));
  assert.ok(preview.review.some((r) => /locked/.test(r.Problem)));

  const run = await fuel.importFile(rows, { dryRun: false, file: 'fuel.xlsx', ...ctx });
  assert.equal(run.imported, 1);
  const tab = sheets.tabs.get('Fuel_Transactions');
  const rec = Object.fromEntries(tab[0].map((k, i) => [k, tab[2][i]]));
  assert.deepEqual([rec.Transaction_Date, rec.Vehicle_ID, rec.Vendor_ID, rec.Total_Amount, rec.Entered_By_User_ID], ['2026-12-05', 'VEH-9001', 'VEN-9001', 1800, 'USR-TEST']);
  assert.equal((await fuel.importFile(rows, { dryRun: false, ...ctx })).imported, 0);
  await assert.rejects(() => fuel.importFile([{ Date: 'x' }], { ...ctx }), (e) => e.code === 'VALIDATION_ERROR');
});
