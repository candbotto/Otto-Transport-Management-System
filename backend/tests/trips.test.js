'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createTripsService } = require('../src/modules/trips/trips.service');
const { createTripImporter, SOURCE_TAB, REVIEW_TAB } = require('../src/modules/trips/trips.import');
const { buildIndex, checkClash, checkDateOrder } = require('../src/modules/trips/trips.rules');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const ctx = { userId: 'USR-TEST', requestId: 'req-test' };
const withSys = (entity) => [...getTab(entity).columns, ...SYSTEM_COLUMNS];
const sys = ['2026-01-01T00:00:00+05:30', 'T', '', '', 'FALSE', 1];

function setup({ trips = [], source = null } = {}) {
  const tabs = {
    Counters: [getTab('counters').columns],
    Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [withSys('vehicles'),
      ['VEH-9001', 'TEST 01 A 0001', '', '', '30+1', ...Array(withSys('vehicles').length - 11).fill(''), ...sys],
      ['VEH-9002', 'TEST 01 A 0002', ...Array(withSys('vehicles').length - 8).fill(''), ...sys]],
    Driver_Master: [withSys('drivers'),
      ['DRV-9001', 'E1', 'TESTDRIVER ONE.K', ...Array(withSys('drivers').length - 9).fill(''), ...sys],
      ['DRV-9002', 'E2', 'TESTDRIVER TWO', ...Array(withSys('drivers').length - 9).fill(''), ...sys]],
    Route_Master: [withSys('routes'),
      ['RTE-9001', 'TESTVILLE TO TEST FACTORY', ...Array(withSys('routes').length - 8).fill(''), ...sys]],
    Trip_Transactions: [withSys('trips'), ...trips],
    [REVIEW_TAB]: [[]],
  };
  if (source) tabs[SOURCE_TAB] = source;
  const sheets = createFakeSheets(tabs);
  const db = createDb({ client: sheets, clock: () => NOW });
  const svc = createTripsService({ db, clock: () => NOW });
  const importer = createTripImporter({ db, clock: () => NOW });
  return { sheets, db, svc, importer };
}

const trip = (o = {}) => ({
  Trip_Date: '2026-12-20', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9002', Route_ID: 'RTE-9001',
  Start_KM: 1000, Closing_KM: 1040, Employees_Travelled: 30, ...o,
});

test('rules: overlap, touching and exact duplicate', () => {
  const idx = buildIndex([{ Trip_ID: 'T1', Trip_Date: '2026-12-01', Vehicle_No: 'X 1', Start_KM: 100, Closing_KM: 150 }]);
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-01', Vehicle_No: 'X1', Start_KM: 150, Closing_KM: 190 }), null);
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-01', Vehicle_No: 'X 2', Start_KM: 100, Closing_KM: 150 }), null);
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-01', Vehicle_No: 'x-1', Start_KM: 100, Closing_KM: 150 }).kind, 'duplicate');
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-02', Vehicle_No: 'X 1', Start_KM: 100, Closing_KM: 150 }).kind, 'overlap');
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-01', Vehicle_No: 'X 1', Start_KM: 149, Closing_KM: 170 }).kind, 'overlap');
  assert.equal(checkClash(idx, { Trip_Date: '2026-12-01', Vehicle_No: 'X 1', Start_KM: 90, Closing_KM: 300 }).kind, 'overlap');
  assert.equal(checkDateOrder(idx, { Trip_Date: '2026-11-30', Vehicle_No: 'X 1', Start_KM: 200, Closing_KM: 230 }).side, 'before');
  assert.equal(checkDateOrder(idx, { Trip_Date: '2026-12-03', Vehicle_No: 'X 1', Start_KM: 200, Closing_KM: 230 }), null);
});

test('create: fills IDs, names from masters, total KM and entry details', async () => {
  const { svc } = setup();
  const t = await svc.create(trip(), ctx);
  assert.equal(t.Trip_ID, 'TRP-000001');
  assert.equal(t.Vehicle_No, 'TEST 01 A 0001');
  assert.equal(t.Driver_Name, 'TESTDRIVER TWO');
  assert.equal(t.Route_Name, 'TESTVILLE TO TEST FACTORY');
  assert.equal(t.Total_KM, 40);
  assert.equal(t.Trip_Type, 'Regular Route');
  assert.equal(t.Entered_By_User_ID, 'USR-TEST');
  assert.match(t.Entry_Timestamp, /^2026-12-22T10:30/);
});

test('create: the same trip twice is refused as a duplicate', async () => {
  const { svc } = setup();
  await svc.create(trip(), ctx);
  await assert.rejects(svc.create(trip(), ctx), (e) => e.code === 'DUPLICATE_TRIP' && /already entered as TRP-000001/.test(e.message));
});

test('create: overlapping KM on another date is refused; touching KM is fine', async () => {
  const { svc } = setup();
  await svc.create(trip(), ctx);
  await assert.rejects(svc.create(trip({ Trip_Date: '2026-12-19', Start_KM: 1030, Closing_KM: 1070 }), ctx),
    (e) => e.code === 'KM_OVERLAP' && e.details.clash.Trip_ID === 'TRP-000001');
  const evening = await svc.create(trip({ Start_KM: 1040, Closing_KM: 1080, Route_ID: '', Route_Name: 'test factory to testville' }), ctx);
  assert.equal(evening.Trip_ID, 'TRP-000002');
  assert.equal(evening.Route_Name, 'TEST FACTORY TO TESTVILLE');
  // Another vehicle may use the same KM numbers.
  await svc.create(trip({ Vehicle_ID: 'VEH-9002' }), ctx);
});

test('create: date that disagrees with the odometer needs confirmation', async () => {
  const { svc } = setup();
  await svc.create(trip({ Trip_Date: '2026-12-20', Start_KM: 1000, Closing_KM: 1040 }), ctx);
  await assert.rejects(svc.create(trip({ Trip_Date: '2026-12-10', Start_KM: 1100, Closing_KM: 1140 }), ctx),
    (e) => e.code === 'CONFIRM_DATE_ORDER');
  const ok = await svc.create(trip({ Trip_Date: '2026-12-10', Start_KM: 1100, Closing_KM: 1140, confirmDateOrder: true }), ctx);
  assert.equal(ok.Trip_ID, 'TRP-000002');
});

test('create: validation rules', async () => {
  const { svc } = setup();
  const f = async (o) => { try { await svc.create(o, ctx); } catch (e) { return e.details && e.details.fields; } return null; };
  assert.equal((await f(trip({ Closing_KM: 1000 }))).Closing_KM, 'must be more than Start KM');
  assert.match((await f(trip({ Closing_KM: 9000 }))).Closing_KM, /limit/);
  assert.equal((await f(trip({ Trip_Date: '2027-01-01' }))).Trip_Date, 'cannot be in the future');
  assert.equal((await f(trip({ Vehicle_ID: 'VEH-0000' }))).Vehicle_ID, 'does not match an existing record');
  assert.equal((await f(trip({ Driver_ID: '' }))).Driver_ID, 'pick a driver or type the name');
  assert.equal((await f(trip({ Route_ID: '' }))).Route_ID, 'pick a route or type it');
  assert.equal(await f(trip({ Route_ID: '', Trip_Type: 'Other' })), null);
  assert.equal((await f(trip({ Total_KM: 5 }))).Total_KM, 'is not allowed');
  assert.equal((await f(trip({ Start_KM: 10.5 }))).Start_KM, 'must be a whole number of KM');
  assert.equal((await f(trip({ Start_Time: '25:00' }))).Start_Time, 'must be a time like 07:30 or 7:30 AM');
});

test('update: own KM do not count as an overlap; others still do', async () => {
  const { svc } = setup();
  const a = await svc.create(trip(), ctx);
  await svc.create(trip({ Start_KM: 1040, Closing_KM: 1080 }), ctx);
  const moved = await svc.update(a.Trip_ID, { expectedVersion: 1, Closing_KM: 1035 }, ctx);
  assert.equal(moved.Total_KM, 35);
  await assert.rejects(svc.update(a.Trip_ID, { expectedVersion: 2, Closing_KM: 1050 }, ctx), (e) => e.code === 'KM_OVERLAP');
});

test('list: filters, newest first, totals over the filtered set, paging', async () => {
  const { svc } = setup();
  await svc.create(trip({ Trip_Date: '2026-12-01', Start_KM: 100, Closing_KM: 150 }), ctx);
  await svc.create(trip({ Trip_Date: '2026-12-02', Start_KM: 150, Closing_KM: 210, Employees_Travelled: 10 }), ctx);
  await svc.create(trip({ Trip_Date: '2026-12-02', Vehicle_ID: 'VEH-9002', Start_KM: 5, Closing_KM: 25, Driver_ID: 'DRV-9001' }), ctx);
  const all = await svc.list({});
  assert.equal(all.total, 3);
  assert.equal(all.data[0].Trip_Date, '2026-12-02');
  const { trips: n, km, employees, vehicles } = all.summary;
  assert.deepEqual({ trips: n, km, employees, vehicles }, { trips: 3, km: 130, employees: 70, vehicles: 2 });
  const v1 = await svc.list({ vehicle: 'VEH-9001' });
  assert.equal(v1.total, 2);
  assert.equal((await svc.list({ from: '2026-12-02', to: '2026-12-02' })).total, 2);
  assert.equal((await svc.list({ driver: 'one' })).total, 1);
  const p = await svc.list({ pageSize: 2, page: 2 });
  assert.equal(p.data.length, 1);
  assert.equal(p.pages, 2);
  const last = await svc.lastForVehicle('VEH-9001');
  assert.equal(last.Closing_KM, 210);
});

const SRC_HEADER = ['Trip_ID', 'Trip_Date', 'Vehicle_No', 'Driver_Name', 'Route_Name', 'Start_KM', 'Closing_KM', 'Total_KM', 'Trip_Type', 'Employees_Travelled'];
const src = (date, veh, drv, s, c, emp = 20) => ['', date, veh, drv, 'testville to test factory', String(s), String(c), String(c - s), 'Regular Route', String(emp)];

test('import: preview writes nothing; import skips duplicates and lists overlaps for review', async () => {
  const source = [SRC_HEADER,
    src('02-Dec-2026', 'TEST 01 A 0001', 'testdriver one', 200, 240), // row 2
    src('01-Dec-2026', 'TEST 01 A 0001', 'Testdriver Two', 100, 150), // row 3
    src('01-Dec-2026', 'TEST 01 A 0001', 'Testdriver Two', 100, 150), // row 4 exact duplicate
    src('03-Dec-2026', 'TEST 01 A 0001', 'Somebody', 230, 260), // row 5 overlaps row 2
    src('03-Dec-2026', 'TEST 01 A 0002', 'Somebody', 230, 260), // row 6 other vehicle: fine
    src('04-Dec-2026', 'TEST 01 A 0001', 'X', 300, 300), // row 7 zero KM
    ['', '05-Dec-2026', 'NOT IN MASTER 9', 'X', 'Somewhere', '10', '', '', 'Other', ''], // row 8 missing KM
  ];
  const { importer, sheets } = setup({ source });

  const preview = await importer.wait(importer.start({ dryRun: true }, ctx).id);
  assert.equal(preview.state, 'done', preview.error && preview.error.message);
  assert.equal(preview.summary.toImport, 3);
  assert.equal(preview.summary.imported, 0);
  assert.equal(sheets.tabs.get('Trip_Transactions').length, 1);
  assert.equal(sheets.tabs.get(REVIEW_TAB).length, 5); // header + 4 problems

  const run = await importer.wait(importer.start({ dryRun: false }, ctx).id);
  const s = run.summary;
  assert.equal(run.state, 'done', run.error && run.error.message);
  assert.deepEqual([s.imported, s.duplicates, s.overlaps, s.invalid, s.alreadyInOtms], [3, 1, 1, 2, 0]);
  assert.equal(s.firstId, 'TRP-000001');
  assert.equal(s.driverLinked, 2); // "testdriver one" → TESTDRIVER ONE.K, "Testdriver Two" exact

  const rows = sheets.tabs.get('Trip_Transactions');
  const header = rows[0];
  const recs = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
  assert.equal(recs[0].Trip_ID, 'TRP-000001');
  assert.equal(recs[0].Trip_Date, '2026-12-01'); // IDs follow the date
  assert.equal(recs[0].Vehicle_ID, 'VEH-9001');
  assert.equal(recs[0].Driver_ID, 'DRV-9002');
  assert.equal(recs[1].Driver_ID, 'DRV-9001');
  assert.equal(recs[0].Entered_By_User_ID, 'IMPORT');

  const review = sheets.tabs.get(REVIEW_TAB);
  const dup = review.find((r) => r[0] === 4);
  assert.match(dup[10], /Duplicate/);
  assert.equal(dup[11], 'TRP-000001');
  const ov = review.find((r) => r[0] === 5);
  assert.match(ov[10], /overlap/);
  assert.equal(ov[11], 'TRP-000002');

  // Running again adds nothing: everything is already in OTMS.
  const again = await importer.wait(importer.start({ dryRun: false }, ctx).id);
  assert.equal(again.summary.imported, 0);
  assert.equal(again.summary.alreadyInOtms, 4); // rows 2, 3, 6 and the copy in row 4
  assert.equal(sheets.tabs.get('Trip_Transactions').length, 4);
  const audit = sheets.tabs.get('Audit_Log');
  assert.ok(audit.some((r) => r.includes('IMPORT')));
});

test('import: only one job at a time', async () => {
  const { importer } = setup({ source: [SRC_HEADER, src('01-Dec-2026', 'TEST 01 A 0001', 'X', 1, 2)] });
  const job = importer.start({ dryRun: true }, ctx);
  assert.throws(() => importer.start({ dryRun: true }, ctx), (e) => e.code === 'CONFLICT');
  await importer.wait(job.id);
});

const { toTime24, to12, seatsOf, shiftFromRoute, arrivalStatus } = require('../src/modules/trips/trips.insights');

test('insights: times, seats, shift and punctuality rules', () => {
  assert.equal(toTime24('8:05 pm'), '20:05');
  assert.equal(toTime24('12:10 AM'), '00:10');
  assert.equal(toTime24('09:10:00'), '09:10');
  assert.equal(toTime24('13:00 pm'), null);
  assert.equal(to12('17:50'), '5:50 PM');
  assert.equal(seatsOf('55+1'), 55);
  assert.equal(seatsOf(''), null);
  assert.equal(shiftFromRoute({ from: 'TESTVILLE', to: 'TEST FACTORY' }), 'Morning');
  assert.equal(shiftFromRoute({ name: 'OTTO FACTORY TO TESTVILLE', from: 'TESTVILLE', to: 'OTTO FACTORY' }), 'Evening'); // name wins
  assert.equal(shiftFromRoute({ name: 'otto to testville' }), 'Evening');
  assert.equal(shiftFromRoute({ name: 'TESTVILLE TO OTTO FACTORY' }), 'Morning');
  assert.equal(shiftFromRoute({ name: 'NEW SITE TO BUS SITE' }), '');
  assert.equal(arrivalStatus('Morning', '09:10'), 'On time');
  assert.equal(arrivalStatus('Morning', '09:11'), 'Late');
  assert.equal(arrivalStatus('Evening', '17:50'), 'On time');
  assert.equal(arrivalStatus('Evening', '17:51'), 'Late');
});

test('trips: shift from route, factory reach time, On time / Late, overload against seats', async () => {
  const { svc } = setup();
  // Shift chosen on the form → Morning; reach = End time.
  const a = await svc.create(trip({ Shift: 'Morning', Start_Time: '07:40', End_Time: '9:25 AM', Employees_Travelled: 33 }), ctx);
  assert.deepEqual([a.Shift, a.Factory_Reach_Time, a.Arrival_Status, a.Seating_Capacity, a.Load_Status, a.Excess_Passengers],
    ['Morning', '09:25', 'Late', 30, 'Overloaded', 3]);
  const b = await svc.create(trip({ Start_KM: 1040, Closing_KM: 1080, Route_ID: '', Route_Name: 'test factory to testville', Start_Time: '17:45', End_Time: '18:40', Employees_Travelled: 30 }), ctx);
  assert.deepEqual([b.Shift, b.Factory_Reach_Time, b.Arrival_Status, b.Load_Status], ['Evening', '17:45', 'On time', 'Within capacity']);
  const c = await svc.update(a.Trip_ID, { expectedVersion: 1, Factory_Reach_Time: '09:05' }, ctx);
  assert.equal(c.Arrival_Status, 'On time');
  const l = await svc.list({});
  assert.deepEqual([l.summary.overloaded, l.summary.onTime, l.summary.late], [1, 2, 0]); // a: still 33 on 30 seats, now 09:05
  assert.equal(l.byVehicle[0].trips, 2);
  assert.equal((await svc.list({ load: 'overloaded' })).total, 1);
  assert.equal((await svc.list({ shift: 'Evening' })).total, 1);
});

test('trips: daily sheet – usual driver and route per shift, next KM, bulk save reports failures', async () => {
  const { svc } = setup();
  await svc.create(trip({ Trip_Date: '2026-12-18', Shift: 'Morning', Start_KM: 900, Closing_KM: 950 }), ctx);
  await svc.create(trip({ Trip_Date: '2026-12-19', Shift: 'Morning', Start_KM: 950, Closing_KM: 1000 }), ctx);
  const plan = await svc.dayPlan({ date: '2026-12-20', shift: 'Morning' });
  const line = plan.lines.find((l) => l.Vehicle_ID === 'VEH-9001');
  assert.deepEqual([line.Driver_ID, line.Route_ID, line.Start_KM, line.entered], ['DRV-9002', 'RTE-9001', 1000, null]);
  const res = await svc.saveDay({ date: '2026-12-20', shift: 'Morning', entries: [
    { Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9002', Route_ID: 'RTE-9001', Start_KM: 1000, Closing_KM: 1040 },
    { Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9002', Route_ID: 'RTE-9001', Start_KM: 1000, Closing_KM: 1040 },
  ] }, ctx);
  assert.deepEqual([res.saved.length, res.failed.length], [1, 1]);
  const again = await svc.dayPlan({ date: '2026-12-20', shift: 'Morning' });
  assert.equal(again.lines.find((l) => l.Vehicle_ID === 'VEH-9001').entered.Trip_ID, res.saved[0].Trip_ID);
  await assert.rejects(svc.dayPlan({ date: '2026-12-20', shift: 'Night' }), (e) => Boolean(e.details.fields.shift));
});

test('trips: daily sheet lists buses first, then Gv, then other types', async () => {
  const { svc, sheets } = setup();
  const h = await sheets.getValues("'Vehicle_Master'!A1:Z1");
  const col = (n) => h[0].indexOf(n);
  const add = async (id, no, type) => { const r = Array(h[0].length).fill(''); r[col('Vehicle_ID')] = id; r[col('Vehicle_No')] = no; r[col('Vehicle_Type')] = type; r[col('Status')] = 'Active'; r[col('Is_Deleted')] = 'FALSE'; r[col('Version')] = 1; await sheets.appendRow('Vehicle_Master', r); };
  await add('VEH-9101', 'TEST 0101', 'Car'); await add('VEH-9102', 'TEST 0102', 'Gv'); await add('VEH-9103', 'TEST 0103', 'Bus');
  const plan = await svc.dayPlan({ date: '2026-12-20', shift: 'Morning' });
  const types = plan.lines.map((l) => l.Vehicle_Type || '');
  const firstGv = types.indexOf('Gv'); const firstCar = types.indexOf('Car');
  assert.ok(types.lastIndexOf('Bus') < firstGv && firstGv < firstCar, types.join(','));
});
