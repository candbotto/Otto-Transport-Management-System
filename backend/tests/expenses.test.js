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
  assert.match(second.Remarks, /Emp No 9001 · Vehicle from trip TRP-900001/);
  assert.equal(recs[0].Allowance_Date, '2025-12-09'); // sorted by date, Excel serial read
  const again = await food.importRows(rows, { dryRun: false, ...ctx });
  assert.equal(again.imported, 0);
  assert.equal(again.alreadyIn, 4); // the repeated row now matches what is in OTMS too
});
