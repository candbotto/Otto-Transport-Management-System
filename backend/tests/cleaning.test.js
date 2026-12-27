'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createCleaningService, statusOf, suggestedWorkingDays, monthlySummary } = require('../src/modules/cleaning/cleaning.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const ctx = { userId: 'USR-TEST' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001' }), row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 09 AB 0002' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'TESTDRIVER ONE' }), row('drivers', { Driver_ID: 'DRV-9002', Employee_ID: '9002', Driver_Name: 'TESTDRIVER TWO' })],
    Route_Master: [W('routes'), row('routes', { Route_ID: 'RTE-9001', Route_Name: 'TEST ROUTE MORNING' })],
    Trip_Transactions: [W('trips'),
      row('trips', { Trip_ID: 'TRP-900001', Trip_Date: '2026-11-02', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Route_ID: 'RTE-9001', Route_Name: 'TEST ROUTE MORNING' }),
      row('trips', { Trip_ID: 'TRP-900002', Trip_Date: '2026-11-02', Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 09 AB 0002', Driver_Name: 'Testdriver Three' })],
    Cleaning_Transactions: [W('cleaning')],
    Cleaning_Working_Days: [W('cleaningMonths')],
    Cleaning_Monthly_Summary: [getTab('cleaningSummary').columns, ['2026-10', 'DRV-9001', '9001', 'OLD MONTH ROW']],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return { sheets, svc: createCleaningService({ db, clock: () => NOW }) };
}
const ok = { Cleaning_Status: 'OK', Alcohol_Check: 'OK', Uniform_Check: 'OK' };

test('cleaning: statuses and working-day suggestion', () => {
  assert.equal(statusOf('ok'), 'OK');
  assert.equal(statusOf('Not ok'), 'Not OK');
  assert.equal(statusOf('NOT OK'), 'Not OK');
  assert.equal(statusOf('maybe'), null);
  assert.equal(suggestedWorkingDays('2026-11'), 25); // November 2026 has 5 Sundays
});

test('cleaning: a day is eligible only when all three checks are OK; one check per driver per day', async () => {
  const { svc } = setup();
  const a = await svc.create({ Cleaning_Date: '2026-11-02', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001', Route_ID: 'RTE-9001', ...ok }, ctx);
  assert.equal(a.Eligible, 'Yes');
  assert.equal(a.Driver_Name, 'TESTDRIVER ONE');
  assert.equal(a.Route_Name, 'TEST ROUTE MORNING');
  assert.equal(a.Vehicle_No, 'TEST 09 AB 0001');
  await assert.rejects(svc.create({ Cleaning_Date: '2026-11-02', Vehicle_ID: 'VEH-9002', Driver_ID: 'DRV-9001', ...ok }, ctx), { code: 'DUPLICATE_ENTRY' });
  const b = await svc.create({ Cleaning_Date: '2026-11-03', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001', ...ok, Alcohol_Check: 'Not OK' }, ctx);
  assert.equal(b.Eligible, 'No');
  await assert.rejects(svc.create({ Cleaning_Date: '2026-11-04', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001', Cleaning_Status: 'OK' }, ctx), (e) => Boolean(e.details.fields.Alcohol_Check && e.details.fields.Uniform_Check));
  await assert.rejects(svc.create({ Cleaning_Date: '2026-12-30', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001', ...ok }, ctx), (e) => Boolean(e.details.fields.Cleaning_Date));
  const fixed = await svc.update(b.Cleaning_ID, { Alcohol_Check: 'OK', expectedVersion: 1 }, ctx);
  assert.equal(fixed.Eligible, 'Yes');
  const l = await svc.list({ month: '2026-11', result: 'eligible' });
  assert.equal(l.total, 2);
});

test('cleaning: monthly amount = fixed ÷ working days × eligible days', async () => {
  const { svc, sheets } = setup();
  // Driver one: 3 eligible days, 1 not. Driver two: 1 eligible day.
  for (const [d, extra] of [['2026-11-02', {}], ['2026-11-03', {}], ['2026-11-04', { Uniform_Check: 'Not OK' }], ['2026-11-05', {}]]) {
    await svc.create({ Cleaning_Date: d, Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001', ...ok, ...extra }, ctx);
  }
  await svc.create({ Cleaning_Date: '2026-11-02', Vehicle_ID: 'VEH-9002', Driver_Name: 'Testdriver Three', ...ok }, ctx);
  let rep = await svc.summary('2026-11');
  assert.equal(rep.workingDays, null); // not entered yet → no amount
  assert.equal(rep.totals.payable, 0);
  await assert.rejects(svc.saveSummary('2026-11', ctx), /working days/);

  await assert.rejects(svc.setMonth('2026-11', { Working_Days: 31 }, ctx), (e) => Boolean(e.details.fields.Working_Days));
  await svc.setMonth('2026-11', { Working_Days: 25 }, ctx);
  rep = await svc.summary('2026-11');
  assert.equal(rep.fixedAmount, 2500);
  assert.equal(rep.dailyRate, 100);
  const one = rep.rows.find((r) => r.Driver_ID === 'DRV-9001');
  assert.deepEqual([one.Days_Checked, one.Eligible_Days, one.Uniform_OK_Days, one.Payable_Amount, one.Employee_ID], [4, 3, 3, 300, '9001']);
  assert.deepEqual(one.Not_Eligible_Dates, ['2026-11-04']);
  const three = rep.rows.find((r) => r.Driver_Name === 'TESTDRIVER THREE');
  assert.equal(three.Payable_Amount, 100);
  assert.equal(rep.totals.payable, 400);

  await svc.setMonth('2026-11', { Working_Days: 26, Fixed_Amount: 2600, Notes: 'test' }, ctx);
  assert.equal((await svc.summary('2026-11')).totals.payable, 400);
  const months = await svc.months();
  assert.deepEqual([months[0].month, months[0].drivers, months[0].payable], ['2026-11', 2, 400]);

  const saved = await svc.saveSummary('2026-11', ctx);
  assert.equal(saved.rows, 2);
  await svc.saveSummary('2026-11', ctx); // saving again replaces, never doubles
  const tab = await sheets.getValues("'Cleaning_Monthly_Summary'!A:N");
  assert.equal(tab.length, 4); // header + old October row + 2 November rows
  assert.equal(tab[1][3], 'OLD MONTH ROW');
});

test('cleaning: eligible days above the working days are not paid extra', () => {
  const checks = [1, 2, 3].map((d) => ({ Cleaning_Date: `2026-11-0${d}`, Driver_ID: 'DRV-9001', Driver_Name: 'X', ...ok }));
  const { rows } = monthlySummary('2026-11', checks, { workingDays: 2, fixedAmount: 2500 });
  assert.deepEqual([rows[0].Payable_Amount, rows[0].Extra_Days_Not_Paid], [2500, 1]);
});

test('cleaning: daily sheet lists that day\'s trips and saves many checks at once', async () => {
  const { svc } = setup();
  const day = await svc.day('2026-11-02');
  assert.equal(day.lines.length, 2);
  assert.equal(day.lines[0].Route_Name, 'TEST ROUTE MORNING');
  const entries = day.lines.map((l) => ({ Vehicle_ID: l.Vehicle_ID, Driver_ID: l.Driver_ID, Driver_Name: l.Driver_Name, Route_ID: l.Route_ID, ...ok }));
  const r = await svc.saveDay({ date: '2026-11-02', entries }, ctx);
  assert.deepEqual([r.saved, r.skipped], [2, 0]);
  const again = await svc.saveDay({ date: '2026-11-02', entries }, ctx);
  assert.deepEqual([again.saved, again.skipped], [0, 2]);
  assert.equal((await svc.day('2026-11-02')).entered, 2);
  assert.deepEqual(await svc.suggest({ date: '2026-11-02', vehicle: 'VEH-9001' }), { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Route_ID: 'RTE-9001', Route_Name: 'TEST ROUTE MORNING' });
});

test('cleaning: checks saved with a name only get Emp Id and bank account from the Driver Master', () => {
  const drivers = [{ Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'S TESTRAJA', Bank_Acc_No: '50100001' }];
  const checks = [
    { Cleaning_Date: '2026-11-02', Driver_ID: '', Driver_Name: 'TESTRAJA S', ...ok },
    { Cleaning_Date: '2026-11-03', Driver_ID: '', Driver_Name: 'TESTRAJA.S', ...ok },
    { Cleaning_Date: '2026-11-03', Driver_ID: '', Driver_Name: 'TESTNEWMAN', ...ok },
  ];
  const { rows } = monthlySummary('2026-11', checks, { workingDays: 25, fixedAmount: 2500, drivers });
  const raja = rows.find((r) => r.Driver_ID === 'DRV-9001');
  assert.deepEqual([raja.Employee_ID, raja.Bank_Acc_No, raja.In_Master, raja.Days_Checked, raja.Driver_Name], ['9001', '50100001', true, 2, 'S TESTRAJA']);
  const other = rows.find((r) => r.Driver_Name === 'TESTNEWMAN');
  assert.deepEqual([other.Employee_ID, other.Bank_Acc_No, other.In_Master], ['', '', false]);
});
