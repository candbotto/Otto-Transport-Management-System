'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createFastagService, classify } = require('../src/modules/fastag/fastag.service');
const { createFoodService } = require('../src/modules/food/food.service');
const { anyDate, dateTimeIso, plateKey } = require('../src/modules/expenses/expense.common');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const ctx = { userId: 'USR-TEST' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'TESTDRIVER ONE' })],
    Route_Master: [W('routes')],
    Trip_Transactions: [W('trips'), row('trips', { Trip_ID: 'TRP-900001', Trip_Date: '2026-11-02', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Driver_Name: 'TESTDRIVER TWO' })],
    FASTag_Transactions: [W('fastag')], Food_Allowance: [W('food')],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return { sheets, fastag: createFastagService({ db }), food: createFoodService({ db, clock: () => NOW }) };
}

const st = (o) => ({
  'Transaction Date Time': '01/11/2026 10:00:00', 'Processed Date Time': '01/11/2026 10:05:00', 'Licence Plate No': 'TEST09AB0001',
  'Tag Account No.': '1001', Group: 'Default', Activity: 'TRIP (RRN NO / TRIP NO)', 'Plaza Code': '0001',
  'Transaction Description': 'Plaza Name:Test Plaza- Lane ID:L01', 'Unique Transaction ID': 'TESTUID1', 'Amount(CR)': '0.00', 'Amount(DR)': '100.00', ...o,
});

test('helpers: dates and plates', () => {
  assert.equal(dateTimeIso('26/11/2026 23:59:02'), '2026-11-26T23:59:02');
  assert.equal(dateTimeIso('28/01/2023 15:10'), '2023-01-28T15:10:00');
  assert.equal(anyDate(46000), '2025-12-09');
  assert.equal(anyDate('2026-11-01 00:00:00'), '2026-11-01');
  assert.equal(plateKey('tn9cu2336'), plateKey('TN 09 CU 2336'));
  assert.equal(classify('ADJUSTMENT', 'Transfer from CUG Account to Prepaid Tolls'), 'Recharge');
  assert.equal(classify('ADJUSTMENT', 'Chargeback Debit Adjustment for the Standard Toll Charge Transaction dated 1-1-2026'), 'Toll correction');
  assert.equal(classify('ADJUSTMENT', 'Charged Rs. 99.12 for Tag Serial No. : 1 towards tag issuance fee'), 'Tag fee');
  assert.equal(classify('ADJUSTMENT', 'Balance Transferred to Vehicle No. TEST1'), 'Balance transfer');
});

test('fastag: statement rows map to the headers; repeats are never imported twice', async () => {
  const { fastag, sheets } = setup();
  const rows = [
    st(),
    st({ 'Unique Transaction ID': 'TESTUID2', 'Amount(DR)': '50.00', 'Licence Plate No': 'TEST99ZZ9999' }),
    st({ Activity: 'ADJUSTMENT', 'Unique Transaction ID': '', 'Plaza Code': '', 'Transaction Description': 'Transfer from CUG Account to Prepaid Tolls', 'Amount(CR)': '500.00', 'Amount(DR)': '0.00' }),
    st(), // same UID again
    { 'Transaction Description': 'Total', 'Amount(CR)': '500', 'Amount(DR)': '150' },
  ];
  const pre = await fastag.importStatement(rows, { dryRun: true, ...ctx });
  assert.deepEqual([pre.toImport, pre.repeatedInFile, pre.totals, pre.outsideMaster, pre.expense, pre.imported], [3, 1, 1, 1, 100, 0]);
  const run = await fastag.importStatement(rows, { dryRun: false, ...ctx });
  assert.equal(run.imported, 3);
  const h = sheets.tabs.get('FASTag_Transactions')[0];
  const rec = Object.fromEntries(h.map((k, i) => [k, sheets.tabs.get('FASTag_Transactions')[1][i]]));
  assert.equal(rec.Transaction_Date, '2026-11-01T10:00:00');
  assert.equal(rec.Vehicle_ID, 'VEH-9001');
  assert.equal(rec.Vehicle_No_Snapshot, 'TEST 09 AB 0001');
  assert.equal(rec.Plaza_Name, 'Test Plaza');
  assert.equal(rec.Lane_ID, 'L01');
  assert.equal(rec.Toll_Amount, 100);
  assert.equal(rec.Transaction_Status, 'Toll');
  assert.match(rec.Remarks, /Plaza code 0001/);
  const again = await fastag.importStatement(rows, { dryRun: false, ...ctx });
  assert.deepEqual([again.imported, again.alreadyIn], [0, 4]);

  const list = await fastag.list({});
  assert.equal(list.total, 2); // vehicle master only by default
  assert.deepEqual(list.summary, { expense: 100, tolls: 100, crossings: 1, recharged: 500, vehicles: 1 });
  assert.equal(list.byVehicle[0].amount, 100);
  const all = await fastag.list({ scope: 'all' });
  assert.deepEqual(all.outside, { rows: 1, amount: 50 });
});

test('food: create, duplicate refused, vehicle-wise totals', async () => {
  const { food } = setup();
  const a = await food.create({ Allowance_Date: '2026-11-02', Driver_ID: 'DRV-9001', Vehicle_ID: 'VEH-9001', Purpose_Of_Work: 'Test route', Allowance_Amount: 100 }, ctx);
  assert.equal(a.Food_ID, 'FOD-000001');
  assert.equal(a.Driver_Name, 'TESTDRIVER ONE');
  assert.equal(a.Vehicle_No, 'TEST 09 AB 0001');
  await assert.rejects(food.create({ Allowance_Date: '2026-11-02', Driver_Name: 'testdriver one', Purpose_Of_Work: 'test route', Allowance_Amount: '100' }, ctx),
    (e) => e.code === 'DUPLICATE_ENTRY');
  await food.create({ Allowance_Date: '2026-11-02', Driver_Name: 'Other Test', Purpose_Of_Work: 'Test OT', Allowance_Amount: 80 }, ctx);
  await assert.rejects(food.create({ Allowance_Date: '2026-11-02', Driver_Name: 'X', Allowance_Amount: 0 }, ctx), (e) => Boolean(e.details.fields.Allowance_Amount));
  const l = await food.list({});
  assert.deepEqual([l.summary.amount, l.summary.vehicleAmount, l.outside.amount], [180, 100, 80]);
});

test('food: import links vehicles from the sheet or from that day\'s trip, skips duplicates', async () => {
  const { food, sheets } = setup();
  const rows = [
    { Date: '2026-11-01', 'Emp No & Vehicle No': 'TEST 09 AB 0001', 'Driver Name': 'Someone', Route: 'Test route', Amt: 100 },
    { Date: '2026-11-02', 'Emp No & Vehicle No': 9001, 'Driver Name': 'Testdriver Two', Route: 'Test route', Amt: 90 },
    { Date: '2026-11-02', 'Emp No & Vehicle No': 9001, 'Driver Name': 'Testdriver Two', Route: 'Test route', Amt: 90 },
    { Date: 46000, 'Emp No & Vehicle No': '', 'Driver Name': 'Nobody', Route: 'Test OT', Amt: 80 },
    { Date: '', 'Driver Name': 'Bad row', Amt: 10 },
  ];
  const r = await food.importRows(rows, { dryRun: false, ...ctx });
  assert.deepEqual([r.imported, r.repeatedInFile, r.unreadable, r.vehicleFromSheet, r.vehicleFromTrips, r.noVehicle, r.driverLinked], [3, 1, 1, 1, 1, 1, 1]);
  const tab = sheets.tabs.get('Food_Allowance');
  const h = tab[0];
  const recs = tab.slice(1).map((x) => Object.fromEntries(h.map((k, i) => [k, x[i]])));
  const second = recs.find((x) => x.Allowance_Date === '2026-11-02');
  assert.equal(second.Vehicle_ID, 'VEH-9001');
  assert.equal(second.Driver_ID, 'DRV-9001');
  assert.equal(second.Employee_No, '9001');
  assert.equal(second.Remarks, 'Vehicle from trip TRP-900001');
  assert.equal(recs[0].Allowance_Date, '2025-12-09'); // sorted by date, Excel serial read
  const again = await food.importRows(rows, { dryRun: false, ...ctx });
  assert.equal(again.imported, 0);
  assert.equal(again.alreadyIn, 4); // the repeated row now matches what is in OTMS too
});

const { createFuelService, strictDmy, productOf } = require('../src/modules/fuel/fuel.service');
const { round2 } = require('../src/modules/expenses/expense.common');

test('fuel: only correct rows are imported; the rest go to the review tab', async () => {
  const H = ['S. NO', 'BUNK NAME', 'VEHICLE NO', 'MODEL', 'CARD NO', 'DATE', 'BILL NO', 'KM', 'OTHERS', 'RATE', 'DIESEL - Ltrs', 'AMOUNT', 'Month-Year', 'Genset', 'Discount'];
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Vehicle_Type: 'Bus' })],
    Vendor_Master: [W('vendors'), row('vendors', { Vendor_ID: 'VEN-9001', Vendor_Name: 'TESTBUNK FUELS', Vendor_Category: 'Fuel' })],
    Fuel_Transactions: [W('fuel')], Fuel_Import_Review: [[]],
    IMPORT_Fuel_Transactions: [['1', '2'], H,
      ['1', 'TESTBUNK', 'TEST09AB0001', '', '', '01/11/2026', 'B1', '1000', '', '100', '10', '₹1,000.00', 'November-2026', '', 'TRUE'], // ok
      ['2', 'TESTBUNK', 'TEST09AB0001', '', '', '01/11/2026', 'B1', '1000', '', '100', '10', '₹1,000.00', 'November-2026', '', 'FALSE'], // repeat
      ['3', 'OTHERBUNK', 'TEST 99', '', '', '02/11/2026', 'B2', '-', 'ADBLIE', '60', '5', '', 'November-2026', '', 'FALSE'], // ok, amount worked out
      ['4', 'TESTBUNK', 'TEST09AB0001', '', '', '03/11/2026', 'B3', '1100', '', '100', '10', '₹5,000.00', 'November-2026', '', 'FALSE'], // amount wrong
      ['5', 'TESTBUNK', 'TEST09AB0001', '', '', '31/11/2026', 'B4', '', '', '100', '10', '₹1,000.00', 'November-2026', '', 'FALSE'], // no such date
      ['6', 'TESTBUNK', 'TEST09AB0001', '', '', '04/11/2026', 'B5', '', '', '100', '900', '₹90,000.00', 'November-2026', '', 'FALSE'], // too many litres
      ['', '', '', '', '', '', '', '', '', '', '', '', '', '', 'FALSE']],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  const fuel = createFuelService({ db, clock: () => NOW });
  const r = await fuel.importFromTab({ dryRun: false, ...ctx });
  assert.deepEqual([r.sourceRows, r.imported, r.repeated, r.invalid, r.amountWorkedOut, r.outsideMaster, r.vendorLinked], [6, 2, 1, 3, 1, 1, 1]);
  const tab = sheets.tabs.get('Fuel_Transactions');
  const recs = tab.slice(1).map((x) => Object.fromEntries(tab[0].map((k, i) => [k, x[i]])));
  assert.deepEqual([recs[0].Vendor_ID, recs[0].Vehicle_ID, recs[0].Vehicle_Type, recs[0].Odometer_KM, recs[0].Product_Type, recs[0].Total_Amount, recs[0].Driver_Name, recs[0].Fuel_Card_ID],
    ['VEN-9001', 'VEH-9001', 'Bus', 1000, 'DIESEL', 1000, '', '']);
  assert.match(recs[0].Remarks, /Discount/);
  assert.deepEqual([recs[1].Product_Type, recs[1].Total_Amount, recs[1].Odometer_KM], ['ADBLUE', 300, '']);
  assert.match(recs[1].Remarks, /Amount worked out/);
  assert.equal(sheets.tabs.get('Fuel_Import_Review').length, 5); // header + repeat + 3 problems
  const again = await fuel.importFromTab({ dryRun: false, ...ctx });
  assert.equal(again.imported, 0);
  const l = await fuel.list({});
  assert.deepEqual([l.summary.fills, l.summary.amount, l.byVehicle[0].litres], [1, 1000, 10]); // vehicle master only by default
  assert.equal(strictDmy('29/02/2025'), null);
  assert.equal(productOf('NAGPUR').product, 'DIESEL');
});

test('fuel: product cards, every month (vehicle master) and bunk-wise totals', async () => {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001' })],
    Fuel_Transactions: [W('fuel'),
      row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-10-05', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Bunk_Vendor_Name: 'BUNK A', Product_Type: 'DIESEL', Quantity: 10, Total_Amount: 1000 }),
      row('fuel', { Fuel_ID: 'FUL-2', Transaction_Date: '2026-11-05', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Bunk_Vendor_Name: 'BUNK A', Product_Type: 'ADBLUE', Quantity: 5, Total_Amount: 300 }),
      row('fuel', { Fuel_ID: 'FUL-3', Transaction_Date: '2026-11-06', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Bunk_Vendor_Name: 'BUNK B', Product_Type: 'OIL', Quantity: 1, Total_Amount: 250 }),
      row('fuel', { Fuel_ID: 'FUL-4', Transaction_Date: '2026-11-07', Vehicle_ID: '', Vehicle_No: 'GENERATOR', Bunk_Vendor_Name: 'BUNK B', Product_Type: 'DIESEL', Quantity: 20, Total_Amount: 2000 })],
  });
  const fuel = createFuelService({ db: createDb({ client: sheets, clock: () => NOW }), clock: () => NOW });
  const nov = await fuel.list({ from: '2026-11-01', to: '2026-11-30', scope: 'all' });
  assert.deepEqual([nov.byProduct.ADBLUE.litres, nov.byProduct.ADBLUE.amount, nov.byProduct.DIESEL.amount, nov.byProduct.OTHER.amount, nov.byProduct.OTHER.products], [5, 300, 2000, 250, ['OIL']]);
  assert.deepEqual(nov.byBunk.map((b) => [b.bunk, b.amount]), [['BUNK B', 2250], ['BUNK A', 300]]);
  assert.deepEqual(nov.byMonth.map((m) => [m.month, m.amount, m.vehicles]), [['2026-11', 550, 1], ['2026-10', 1000, 1]]); // master vehicles only, every month
});

test('fuel: fuel-by-vehicle counts diesel and petrol only, lists all products, type filter', async () => {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'),
      row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Vehicle_Type: 'Bus' }),
      row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 09 AB 0002', Vehicle_Type: 'Bike' })],
    Fuel_Transactions: [W('fuel'),
      row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-11-05', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Product_Type: 'DIESEL', Quantity: 100, Total_Amount: 10000 }),
      row('fuel', { Fuel_ID: 'FUL-2', Transaction_Date: '2026-11-06', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Product_Type: 'ADBLUE', Quantity: 10, Total_Amount: 600 }),
      row('fuel', { Fuel_ID: 'FUL-3', Transaction_Date: '2026-11-06', Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 09 AB 0002', Product_Type: 'PETROL', Quantity: 5, Total_Amount: 500 })],
  });
  const fuel = createFuelService({ db: createDb({ client: sheets, clock: () => NOW }), clock: () => NOW });
  const l = await fuel.list({ from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(l.fuelByVehicle.map((v) => [v.Vehicle_No, v.Vehicle_Type, v.Fuel_Type, v.fuelFills, v.fuelLitres, v.adblue.litres, v.amount]),
    [['TEST 09 AB 0001', 'Bus', 'DIESEL', 1, 100, 10, 10600], ['TEST 09 AB 0002', 'Bike', 'PETROL', 1, 5, 0, 500]]);
  assert.equal(l.fuelByVehicle[0].share, round2(10600 / 11100 * 100));
  assert.deepEqual(l.summary.vehicleTypes, ['Bike', 'Bus']);
  assert.equal((await fuel.list({ from: '2026-11-01', to: '2026-11-30', vtype: 'Bike' })).fuelByVehicle.length, 1);
});

const { createMaintenanceService } = require('../src/modules/maintenance/maintenance.service');
const { createVendorMatcher } = require('../src/modules/maintenance/vendorMatch');

test('maintenance: vendor spellings map to the vendor master; combined shops and people do not', () => {
  const m = createVendorMatcher([
    { Vendor_ID: 'VEN-1', Vendor_Name: 'M R TURNING WORKS' }, { Vendor_ID: 'VEN-2', Vendor_Name: 'SEETHA AUTOMOBILES' },
    { Vendor_ID: 'VEN-3', Vendor_Name: 'RTO-SRIPERUMBADUR' }, { Vendor_ID: 'VEN-4', Vendor_Name: 'SRI VENKATESWARA SPRING & BODY WORK' },
  ]);
  assert.equal(m('NEW M.R.TURNING WORKS').vendor.Vendor_ID, 'VEN-1');
  assert.equal(m('Seetha auto mobiles').vendor.Vendor_ID, 'VEN-2');
  assert.equal(m('SRIPERUMBUDUR RTO').vendor.Vendor_ID, 'VEN-3');
  assert.equal(m('SRI VENKATESWARA SPRING & BODY WORKS').vendor.Vendor_ID, 'VEN-4');
  assert.equal(m('SEETHA AUTO MOBILES & PRANAV MOTORS'), null);
  assert.equal(m('MUTHUSELVAM 2613'), null);
  assert.equal(m('NILL'), null);
});

test('maintenance: import maps every readable row to the headers, skips repeats, fixes year typos from the bill date', async () => {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Vehicle_Type: 'Bus' })],
    Vendor_Master: [W('vendors'), row('vendors', { Vendor_ID: 'VEN-9001', Vendor_Name: 'TEST TURNING WORKS' })],
    Maintenance_Transactions: [W('maintenance')], Maintenance_Import_Review: [[]],
    IMPORT_Maintenance_Transactions: [[''], ['', 'Vehicle Maintenance Details'], [],
      ['', 'Date', 'Vehicle No', 'Bill Date', 'Bill No', 'Vendor Name', 'Particulars / Description', 'Bill Amount', '', '', 'Own Labour Cost', 'Remarks', 'MONTH'],
      ['', '', '', '', '', '', '', 'Spares Cost', 'Labour Cost', 'Total Amount'],
      ['', '01/10/2026', 'TEST09AB0001', '01/10/2026', '270', 'test turning works', 'HUB WORK', '', '₹1,200', '₹1,200', '', 'Done', 'October-2026'],
      ['', '01/10/2026', 'TEST09AB0001', '01/10/2026', '270', 'test turning works', 'HUB WORK', '', '₹1,200', '₹1,200', '', 'Done', 'October-2026'],
      ['', '02-10-2026', 'TEST 99', '02/10/2026', 'NILL', 'Some Shop & Other Shop', 'PARTS', '₹500', '₹100', '₹600', '', '', 'October-2026'],
      ['', '03/10/0202', 'TEST09AB0001', '03/10/2026', 'B9', 'Unknown Shop', 'TYRE', '', '₹300', '₹300', '', '', 'October-2026'],
      ['', 'xx', 'TEST09AB0001', '', '', 'Shop', 'X', '', '', '₹10', '', '', '']],
  });
  const svc = createMaintenanceService({ db: createDb({ client: sheets, clock: () => NOW }), clock: () => NOW });
  const r = await svc.importFromTab({ dryRun: false, ...ctx });
  assert.deepEqual([r.sourceRows, r.imported, r.repeated, r.unreadable, r.dateFromBill, r.vendorLinked, r.outsideMaster], [5, 3, 1, 1, 1, 1, 1]);
  const tab = sheets.tabs.get('Maintenance_Transactions');
  const recs = tab.slice(1).map((x) => Object.fromEntries(tab[0].map((k, i) => [k, x[i]])));
  assert.deepEqual([recs[0].Vendor_ID, recs[0].Vendor_Name, recs[0].Vehicle_ID, recs[0].Labour_Amount, recs[0].Total_Amount, recs[0].Bill_No],
    ['VEN-9001', 'TEST TURNING WORKS', 'VEH-9001', 1200, 1200, '270']);
  assert.equal(recs[0].Remarks, 'Done'); // same name in other letter case: no note
  assert.deepEqual([recs[1].Bill_No, recs[1].Vendor_ID, recs[1].Vendor_Name, recs[1].Spare_Amount], ['', '', 'SOME SHOP & OTHER SHOP', 500]);
  assert.equal(recs[2].Maintenance_Date, '2026-10-03');
  assert.match(recs[2].Remarks, /bill date used/);
  const l = await svc.list({});
  assert.deepEqual([l.summary.entries, l.summary.total, l.byVehicle[0].total, l.outside.amount, l.byVendor.length], [3, 2100, 1500, 600, 3]);
  assert.equal((await svc.importFromTab({ dryRun: false, ...ctx })).imported, 0);
});

test('maintenance: re-linking vendors after the vendor master grows touches only unlinked bills', async () => {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles')],
    Vendor_Master: [W('vendors'), row('vendors', { Vendor_ID: 'VEN-9001', Vendor_Name: 'TEST TURNING WORKS' }), row('vendors', { Vendor_ID: 'VEN-9002', Vendor_Name: 'Test Tyres' })],
    Maintenance_Transactions: [W('maintenance'),
      row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-10-01', Vendor_ID: 'VEN-9001', Vendor_Name: 'TEST TURNING WORKS', Total_Amount: 100 }),
      row('maintenance', { Maintenance_ID: 'MNT-2', Maintenance_Date: '2026-10-02', Vendor_ID: '', Vendor_Name: 'TEST TYRES', Total_Amount: 200, Remarks: 'Kept' }),
      row('maintenance', { Maintenance_ID: 'MNT-3', Maintenance_Date: '2026-10-03', Vendor_ID: '', Vendor_Name: 'SOMEONE ELSE', Total_Amount: 300 })],
  });
  const svc = createMaintenanceService({ db: createDb({ client: sheets, clock: () => NOW }), clock: () => NOW });
  assert.equal((await svc.relinkVendors({ dryRun: true, ...ctx })).linked, 1);
  assert.equal(sheets.tabs.get('Maintenance_Transactions')[2][4], '');
  const r = await svc.relinkVendors({ dryRun: false, ...ctx });
  assert.deepEqual(r.byVendor, { 'Test Tyres': 1 });
  const tab = sheets.tabs.get('Maintenance_Transactions');
  const recs = tab.slice(1).map((x) => Object.fromEntries(tab[0].map((k, i) => [k, x[i]])));
  assert.deepEqual([recs[1].Vendor_ID, recs[1].Vendor_Name, recs[1].Remarks, recs[1].Version], ['VEN-9002', 'Test Tyres', 'Kept', 2]);
  assert.deepEqual([recs[0].Version, recs[2].Vendor_ID, recs[0].Maintenance_Date], [1, '', '2026-10-01']);
  assert.ok(sheets.tabs.get('Audit_Log').some((x) => x.includes('UPDATE_MANY')));
});

const { foodDate } = require('../src/modules/food/food.service');

test('food: tab import reads all date styles, keeps employee numbers, gives driver-wise and monthly totals', async () => {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001' })],
    Driver_Master: [W('drivers')], Trip_Transactions: [W('trips')], Food_Allowance: [W('food')], Food_Import_Review: [[]],
    IMPORT_Food_Allowance: [[], ['', '', '', '', '₹1,000'],
      ['Date', 'Emp No & Vehicle No', 'Driver Name', 'Route', 'Amt', 'Month Year'],
      ['05/10/2026', '9001', 'Test One', 'Testville', '100', 'October-2026', 'FOOD EXPENSES'],
      ['06-10-2026', 'TEST 09 AB 0001', 'TEST ONE', 'Testville', '80', 'October-2026', 'FOOD EXPENSES'],
      ['07-11-26', '', 'Test Two', 'Other place', '90', 'November-2026', 'FOOD EXPENSES'],
      ['07-11-26', '', 'Test Two', 'Other place', '90', 'November-2026', 'FOOD EXPENSES'],
      ['xx', '', 'Test Two', 'Other place', '90', '', 'FOOD EXPENSES']],
  });
  const food = createFoodService({ db: createDb({ client: sheets, clock: () => NOW }), clock: () => NOW });
  const r = await food.importFromTab({ dryRun: false, ...ctx });
  assert.deepEqual([r.imported, r.repeatedInFile, r.unreadable, r.reviewRows], [3, 1, 1, 2]);
  assert.equal(foodDate('07-11-26'), '2026-11-07');
  const l = await food.list({});
  assert.deepEqual(l.byDriver.map((d) => [d.Driver_Name, d.entries, d.amount, d.empNos.join(',')]), [['TEST ONE', 2, 180, '9001'], ['TEST TWO', 1, 90, '']]);
  assert.deepEqual(l.byMonth.map((m) => [m.month, m.amount, m.drivers]), [['2026-11', 90, 1], ['2026-10', 180, 1]]);
  assert.equal((await food.list({ driverKey: 'TESTONE' })).total, 2);
  assert.equal(sheets.tabs.get('Food_Import_Review').length, 3);
});

test('food: link entries to the Driver master by employee no, then exact name', async () => {
  const { createFakeSheets: mk } = require('./helpers/fakeSheets');
  const sheets = mk({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'TEST DRIVER ONE' }), row('drivers', { Driver_ID: 'DRV-9002', Driver_Name: 'TEST TWIN' }), row('drivers', { Driver_ID: 'DRV-9003', Driver_Name: 'Test Twin' })],
    Vehicle_Master: [W('vehicles')], Trip_Transactions: [W('trips')],
    Food_Allowance: [W('food'),
      row('food', { Food_ID: 'FOD-1', Allowance_Date: '2026-12-01', Driver_Name: 'whatever', Employee_No: '9001', Allowance_Amount: 100 }),
      row('food', { Food_ID: 'FOD-2', Allowance_Date: '2026-12-01', Driver_Name: 'test.driver one', Allowance_Amount: 100 }),
      row('food', { Food_ID: 'FOD-3', Allowance_Date: '2026-12-01', Driver_Name: 'TEST TWIN', Allowance_Amount: 100 })],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  const svc = createFoodService({ db, clock: () => NOW });
  const r = await svc.linkDrivers({ dryRun: false, ...ctx });
  assert.deepEqual([r.byEmpNo, r.byName, r.notLinked], [1, 1, 1]); // two drivers named TEST TWIN → not linked
  const rows = (await db.repo('food').findAll()).map((x) => `${x.Driver_ID}|${x.Employee_No}`);
  assert.deepEqual(rows, ['DRV-9001|9001', 'DRV-9001|9001', '|']); // emp no from the master filled in
  assert.equal(r.empFilled, 1);
  const e = await svc.create({ Allowance_Date: '2026-12-02', Driver_ID: 'DRV-9001', Employee_No: '1234', Allowance_Amount: 50 }, ctx);
  assert.equal(e.Employee_No, '9001'); // a master driver always carries the master's employee number
});

test('fastag: statement rows already entered daily are skipped and listed, each daily entry matches once', async () => {
  const { fastag } = setup();
  const daily = await fastag.create({ Transaction_Date: '2026-11-01', Transaction_Time: '09:55', Vehicle_ID: 'VEH-9001', Transaction_Status: 'Toll', Amount: 100, Plaza_Name: 'Test Plaza' }, ctx);
  const rows = [
    st(), // same vehicle, date, type, amount as the daily entry
    st({ 'Unique Transaction ID': 'TESTUID2', 'Transaction Date Time': '01/11/2026 18:00:00' }), // a second equal toll that day: new
    st({ 'Unique Transaction ID': 'TESTUID3', 'Amount(DR)': '120.00' }), // different amount: new
  ];
  const pre = await fastag.importStatement(rows, { dryRun: true, ...ctx });
  assert.deepEqual([pre.toImport, pre.enteredDaily], [2, 1]);
  assert.equal(pre.daily[0].dailyId, daily.FASTag_Transaction_ID);
  assert.equal(pre.daily[0].reference, 'TESTUID1');
  const run = await fastag.importStatement(rows, { dryRun: false, ...ctx });
  assert.equal(run.imported, 2);
  const list = await fastag.list({ from: '2026-11-01', to: '2026-11-30' });
  assert.equal(list.summary.tolls, 320); // 100 daily + 100 + 120, not counted twice
});
