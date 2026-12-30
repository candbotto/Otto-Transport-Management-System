'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { TABS, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createArchiveService, cutoffFor, toRanges } = require('../src/modules/storage/archive.service');
const { createStorageService } = require('../src/modules/storage/storage.service');

// Clearly fake rows only.
const cols = (key) => [...TABS[key].columns, ...SYSTEM_COLUMNS.filter((c) => !TABS[key].columns.includes(c))];
function tripRows(dates) {
  const c = cols('trips');
  return [c, ...dates.map((d, i) => c.map((h) => ({
    Trip_ID: `TRP-${String(i + 1).padStart(6, '0')}`, Trip_Date: d, Vehicle_No: 'TN00FK0001', Driver_Name: 'Fake Driver',
    Start_KM: 1000 + i * 50, Closing_KM: 1040 + i * 50, Is_Deleted: 'FALSE', Version: 1,
  }[h] ?? '')))];
}
function setup(dates, { otPending = false } = {}) {
  const ot = cols('overtime');
  const main = createFakeSheets({
    Trip_Transactions: tripRows(dates),
    OT_Transactions: [ot, ot.map((h) => ({ OT_ID: 'OT-0001', OT_Date: '2025-01-10', Approval_Status: otPending ? 'Pending' : 'Approved', Is_Deleted: 'FALSE', Version: 1 }[h] ?? ''))],
    Fuel_Transactions: [cols('fuel')], Maintenance_Transactions: [cols('maintenance')], FASTag_Transactions: [cols('fastag')],
    Food_Allowance: [cols('food')], Cleaning_Transactions: [cols('cleaning')],
    Counters: [['Entity', 'Last_Number']], Audit_Log: [['Audit_ID', 'Timestamp', 'User_ID', 'Action', 'Entity', 'Record_ID', 'Before_JSON', 'After_JSON', 'Request_ID']],
  });
  const arch = createFakeSheets({});
  const clock = () => new Date('2026-12-24T06:00:00Z');
  const db = createDb({ client: main, cacheTtlMs: 60000, clock });
  const archive = createArchiveService({ db, archiveClient: arch, clock });
  return { main, arch, db, archive };
}

test('archive: keeps this month and the 4 before it', () => {
  assert.equal(cutoffFor('2026-12-24'), '2026-08-01');
  assert.equal(cutoffFor('2026-03-01'), '2025-11-01');
  assert.deepEqual(toRanges([7, 3, 4, 5, 9]), [{ start: 3, end: 5 }, { start: 7, end: 7 }, { start: 9, end: 9 }]);
});

test('archive: old rows are copied, checked, then removed; recent, undated and pending rows stay; nothing doubles on a re-run', async () => {
  const dates = ['2024-05-01', '2026-07-31', '2026-08-01', '2025-12-15', 'not a date', '2026-12-20', '2023-01-02'];
  const { main, arch, db, archive } = setup(dates, { otPending: true });
  const plan = await archive.plan();
  assert.equal(plan.keepFrom, '2026-08-01');
  const trips = plan.tabs.find((t) => t.entity === 'trips');
  assert.equal(trips.toMove, 4);
  assert.equal(trips.undated, 1);
  assert.equal(plan.tabs.find((t) => t.entity === 'overtime').toMove, 0); // still waiting for approval

  const res = await archive.run({ trigger: 'test', userId: 'USR-TEST' });
  assert.ok(res.ok, JSON.stringify(res.results));
  assert.equal(res.moved, 4);
  const left = (await db.repo('trips').findAll()).map((r) => r.Trip_Date).sort();
  assert.deepEqual(left, ['2026-08-01', '2026-12-20', 'not a date']);
  const archived = arch.tabs.get('Trip_Transactions');
  assert.deepEqual(archived[0], cols('trips'));
  assert.deepEqual(archived.slice(1).map((r) => r[1]).sort(), ['2023-01-02', '2024-05-01', '2025-12-15', '2026-07-31']);
  // values arrive unchanged
  const one = archived.find((r) => r[1] === '2024-05-01');
  assert.equal(one[0], 'TRP-000001');
  assert.equal(Number(one[cols('trips').indexOf('Closing_KM')]), 1040);
  assert.ok(arch.tabs.get('Archive_Log').length === 2);
  assert.ok(main.tabs.get('Audit_Log').some((r) => r.includes('ARCHIVE')));

  const again = await archive.run({ trigger: 'test' });
  assert.equal(again.moved, 0);
  assert.equal(arch.tabs.get('Trip_Transactions').length, 5);
});

test('archive: if removing fails after the copy, nothing is lost and the next run finishes without duplicates', async () => {
  const { main, arch, db, archive } = setup(['2024-01-01', '2024-02-01', '2026-12-01']);
  const realDelete = main.deleteRows;
  main.deleteRows = async () => { throw new Error('network down'); };
  const first = await archive.run();
  assert.equal(first.ok, false);
  assert.equal((await db.repo('trips').findAll()).length, 3); // still all in the main sheet
  assert.equal(arch.tabs.get('Trip_Transactions').length, 3); // copied (header + 2)
  main.deleteRows = realDelete;
  const second = await archive.run();
  assert.ok(second.ok);
  assert.equal((await db.repo('trips').findAll()).length, 1);
  assert.equal(arch.tabs.get('Trip_Transactions').length, 3); // no duplicates
});

test('archive: if the sheet changed under it, nothing is removed', async () => {
  const { main, db, archive } = setup(['2024-01-01', '2026-12-01']);
  const realGet = main.getValues.bind(main);
  let calls = 0;
  main.getValues = async (range) => {
    const out = await realGet(range);
    if (/Trip_Transactions'!A:A$/.test(range) && ++calls === 1) return out.map((r, i) => (i === 1 ? ['SOMETHING-ELSE'] : r));
    return out;
  };
  const res = await archive.run();
  assert.equal(res.ok, false);
  assert.match(res.results.find((r) => r.entity === 'trips').error, /changed/);
  assert.equal((await db.repo('trips').findAll()).length, 2);
});

test('storage: sizes of both spreadsheets with rows and date ranges', async () => {
  const { arch, db, archive } = setup(['2024-01-01', '2026-12-01']);
  await archive.run();
  const s = createStorageService({ db, archiveClient: arch, archive });
  const out = await s.summary();
  const t = out.main.tabs.find((x) => x.tab === 'Trip_Transactions');
  assert.equal(t.dataRows, 1);
  assert.equal(t.oldest, '2026-12-01');
  assert.ok(out.main.cells > 0 && out.main.limit === 20000000);
  const a = out.archive.tabs.find((x) => x.tab === 'Trip_Transactions');
  assert.equal(a.dataRows, 1);
  assert.equal(a.oldest, '2024-01-01');
  assert.equal(out.plan.total, 0);
  assert.equal(out.status.configured, true);
});

test('storage: archive tabs are read in two batch reads, not one read per tab (30 Dec 2026 speed fix)', async () => {
  const { arch, db, archive } = setup(['2024-01-01', '2026-12-01']);
  await archive.run();
  let single = 0; let batch = 0;
  const g = arch.getValues.bind(arch); const b = arch.batchGetValues.bind(arch);
  let inBatch = false;
  arch.getValues = async (r) => { if (!inBatch) single += 1; return g(r); };
  arch.batchGetValues = async (r) => { batch += 1; inBatch = true; try { return await b(r); } finally { inBatch = false; } };
  const out = await createStorageService({ db, archiveClient: arch, archive }).summary();
  assert.equal(single, 0);
  assert.equal(batch, 2);
  assert.equal(out.archive.tabs.find((x) => x.tab === 'Trip_Transactions').dataRows, 1);
});

test('reports: every year gives the same figures after archiving (main + archive read together)', async () => {
  const { createCombinedDb } = require('../src/db/combined');
  const { ARCHIVED } = require('../src/modules/storage/archive.service');
  const mk = (key, n, f) => [cols(key), ...Array.from({ length: n }, (_, i) => { const o = { Is_Deleted: 'FALSE', Version: 1, ...f(i) }; return cols(key).map((h) => o[h] ?? ''); })];
  const day = (i) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  const veh = (i) => `VEH-000${(i % 3) + 1}`;
  const data = {
    Vehicle_Master: mk('vehicles', 3, (i) => ({ Vehicle_ID: `VEH-000${i + 1}`, Vehicle_No: `TN00FK000${i + 1}`, Vehicle_Type: 'Bus', Capacity: 40, Status: 'Active', Tank_Capacity: 200 })),
    Driver_Master: mk('drivers', 2, (i) => ({ Driver_ID: `DRV-000${i + 1}`, Driver_Name: `Fake Driver ${i + 1}`, Status: 'Active' })),
    Vendor_Master: [cols('vendors')], Route_Master: [cols('routes')], Fuel_Card_Master: [cols('fuelCards')], OT_Slab_Master: [cols('otSlabs')],
    Trip_Transactions: mk('trips', 700, (i) => ({ Trip_ID: `TRP-${String(i + 1).padStart(6, '0')}`, Trip_Date: day(i), Vehicle_ID: veh(i), Vehicle_No: `TN00FK000${(i % 3) + 1}`, Start_KM: 1000 + i * 60, Closing_KM: 1050 + i * 60, Total_KM: 50, Employees_Travelled: 20 + (i % 15) })),
    Fuel_Transactions: mk('fuel', 300, (i) => ({ Fuel_ID: `FUL-${String(i + 1).padStart(6, '0')}`, Transaction_Date: day(i * 2), Vehicle_ID: veh(i), Quantity: 40 + (i % 9), Rate_Per_Unit: 92, Total_Amount: (40 + (i % 9)) * 92, Product_Type: 'DIESEL' })),
    Maintenance_Transactions: mk('maintenance', 80, (i) => ({ Maintenance_ID: `MNT-${String(i + 1).padStart(6, '0')}`, Maintenance_Date: day(i * 8), Vehicle_ID: veh(i), Total_Amount: 1500 + i * 10 })),
    FASTag_Transactions: mk('fastag', 400, (i) => ({ FASTag_Transaction_ID: `FTG-${String(i + 1).padStart(6, '0')}`, Transaction_Date: day(i + 3), Vehicle_ID: veh(i), Amount: 85 })),
    Food_Allowance: mk('food', 200, (i) => ({ Food_ID: `FOD-${String(i + 1).padStart(6, '0')}`, Allowance_Date: day(i * 3), Driver_ID: 'DRV-0001', Vehicle_ID: veh(i), Allowance_Amount: 150 })),
    Cleaning_Transactions: [cols('cleaning')], OT_Transactions: [cols('overtime')],
    Counters: [['Entity', 'Last_Number']], Audit_Log: [['Audit_ID', 'Timestamp', 'User_ID', 'Action', 'Entity', 'Record_ID', 'Before_JSON', 'After_JSON', 'Request_ID']],
  };
  const clock = () => new Date('2026-12-24T06:00:00Z');
  const build = (dbx) => {
    const svc = {
      trips: require('../src/modules/trips/trips.service').createTripsService({ db: dbx, clock }),
      fuel: require('../src/modules/fuel/fuel.service').createFuelService({ db: dbx, clock }),
      maintenance: require('../src/modules/maintenance/maintenance.service').createMaintenanceService({ db: dbx, clock }),
      fastag: require('../src/modules/fastag/fastag.service').createFastagService({ db: dbx, clock }),
      food: require('../src/modules/food/food.service').createFoodService({ db: dbx, clock }),
    };
    return { svc, rep: require('../src/modules/reports/reports.service').createReportsService({ db: dbx, services: svc, clock }) };
  };
  const queries = [[{}], [{ from: '2025-04-01', to: '2026-03-31' }], [{ from: '2025-01-01', to: '2025-12-31' }], [{ from: '2026-06-15', to: '2026-12-24' }]];
  const json = (x) => JSON.parse(JSON.stringify(x));

  const main = createFakeSheets(data);
  const db = createDb({ client: main, cacheTtlMs: 60000, clock });
  const before = build(db);
  const expect = [];
  for (const [q] of queries) {
    expect.push(json(await before.rep.vehicleCosts(q)));
    for (const m of ['fuel', 'maintenance', 'fastag', 'food']) expect.push(json(await before.rep.moduleTotals(m, q)));
  }

  const arch = createFakeSheets({});
  const archive = createArchiveService({ db, archiveClient: arch, clock });
  const res = await archive.run();
  assert.ok(res.ok, JSON.stringify(res.results));
  assert.ok(res.moved > 1000);
  assert.ok((await db.repo('trips').findAll()).length < 200); // the main sheet keeps 5 months

  const archiveDb = createDb({ client: arch, cacheTtlMs: 60000, clock });
  const combined = createCombinedDb({ main: db, archive: archiveDb, archived: Object.keys(ARCHIVED), cacheTtlMs: 60000 });
  const after = build(combined);
  const got = [];
  for (const [q] of queries) {
    got.push(json(await after.rep.vehicleCosts(q)));
    for (const m of ['fuel', 'maintenance', 'fastag', 'food']) got.push(json(await after.rep.moduleTotals(m, q)));
  }
  assert.ok(expect[0].rows.length === 3 && expect[0].rows[0].total > 0 && expect[0].rows[0].trips > 0, JSON.stringify(expect[0]).slice(0, 300));
  assert.deepEqual(got, expect);
});

test('reports: an archive tab that does not exist yet counts as empty and is asked for only once', async () => {
  const { createCombinedDb } = require('../src/db/combined');
  const { createFakeSheets } = require('./helpers/fakeSheets');
  const { createDb } = require('../src/db');
  const mainClient = createFakeSheets({ OT_Transactions: [cols('overtime')] });
  const archClient = createFakeSheets({}); // no OT_Transactions tab in the archive
  let asked = 0;
  const getValues = archClient.getValues.bind(archClient);
  archClient.getValues = (range) => { asked += 1; return getValues(range); };
  if (archClient.batchGetValues) { const b = archClient.batchGetValues.bind(archClient); archClient.batchGetValues = (r) => { asked += 1; return b(r); }; }
  const db = createDb({ client: mainClient, cacheTtlMs: 0 });
  const combined = createCombinedDb({ main: db, archive: createDb({ client: archClient, cacheTtlMs: 0 }), archived: ['overtime'], cacheTtlMs: 0 });
  assert.deepEqual(await combined.repo('overtime').findAll(), []);
  const first = asked;
  assert.ok(first >= 1);
  for (let i = 0; i < 5; i += 1) await combined.repo('overtime').findAll();
  assert.equal(asked, first, 'Google is not asked again for a tab known to be missing');
  assert.deepEqual(combined.absentTabs(), ['overtime']);
  combined.forgetMissing();
  await combined.repo('overtime').findAll();
  assert.ok(asked > first, 'asked again after an archive run');
});
