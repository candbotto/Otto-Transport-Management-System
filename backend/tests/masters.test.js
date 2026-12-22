'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createMasterService } = require('../src/modules/masters/masters.service');
const { MASTERS, yearsBetween } = require('../src/modules/masters/masters.config');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z'); // 10:30 IST
const ctx = { userId: 'USR-TEST', requestId: 'req-test' };

function setup(extra = {}) {
  const tabs = { Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns] };
  for (const key of Object.keys(MASTERS)) {
    const def = getTab(MASTERS[key].entity);
    tabs[def.tab] = [[...def.columns, ...SYSTEM_COLUMNS]];
  }
  Object.assign(tabs, extra);
  const sheets = createFakeSheets(tabs);
  const db = createDb({ client: sheets, clock: () => NOW });
  const svc = (k) => createMasterService({ db, key: k, clock: () => NOW });
  return { sheets, db, svc };
}

test('vehicle: create normalises values, computes age, gives next ID', async () => {
  const { svc, sheets } = setup();
  const v = await svc('vehicles').create({ Vehicle_No: ' tn 01  test 0001 ', Capacity: '12+1', Registration_Date: '22/12/2020', Fuel_Type: 'TestFuel' }, ctx);
  assert.equal(v.Vehicle_ID, 'VEH-0001');
  assert.equal(v.Vehicle_No, 'TN 01 TEST 0001');
  assert.equal(v.Capacity, '12+1');
  assert.equal(v.Registration_Date, '2020-12-22');
  assert.equal(v.Vehicle_Ageing, 6);
  assert.equal(v.Status, 'Active');
  assert.equal(v.Version, 1);
  const row = sheets.tabs.get('Vehicle_Master')[1];
  assert.ok(row.includes('2020-12-22')); // stored as text, not reformatted
});

test('vehicle: duplicate number (ignoring spaces/hyphens/case) is refused', async () => {
  const { svc } = setup();
  await svc('vehicles').create({ Vehicle_No: 'TN01TEST0002' }, ctx);
  await assert.rejects(svc('vehicles').create({ Vehicle_No: 'tn-01 test 0002' }, ctx),
    (e) => e.code === 'VALIDATION_ERROR' && /already used/.test(e.details.fields.Vehicle_No));
});

test('vehicle: rules – required, pattern, future registration, unknown fields', async () => {
  const { svc } = setup();
  const s = svc('vehicles');
  await assert.rejects(s.create({}, ctx), (e) => e.details.fields.Vehicle_No === 'is required');
  await assert.rejects(s.create({ Vehicle_No: 'TN@01' }, ctx), (e) => /letters, numbers/.test(e.details.fields.Vehicle_No));
  await assert.rejects(s.create({ Vehicle_No: 'TEST 1', Registration_Date: '2027-01-01' }, ctx), (e) => /future/.test(e.details.fields.Registration_Date));
  await assert.rejects(s.create({ Vehicle_No: 'TEST 1', Vehicle_Ageing: 3 }, ctx), (e) => e.details.fields.Vehicle_Ageing === 'is not allowed');
  await assert.rejects(s.create({ Vehicle_No: 'TEST 1', Capacity: '2.5' }, ctx), (e) => /55\+1/.test(e.details.fields.Capacity));
  await assert.rejects(s.create({ Vehicle_No: 'TEST 1', Status: 'Gone' }, ctx), (e) => /one of/.test(e.details.fields.Status));
});

test('driver: phone normalised, licence unique, optional fields stay optional', async () => {
  const { svc } = setup();
  const d = await svc('drivers').create({ Driver_Name: 'Test Driver One', Mobile: '+91 98765 43210', License_No: 'tn-test-001', License_Expiry: '1-Jan-2027' }, ctx);
  assert.equal(d.Driver_ID, 'DRV-0001');
  assert.equal(d.Mobile, '9876543210');
  assert.equal(d.License_No, 'TN-TEST-001');
  assert.equal(d.License_Expiry, '2027-01-01');
  await assert.rejects(svc('drivers').create({ Driver_Name: 'Test Driver Two', Mobile: '12345' }, ctx), (e) => /10-digit/.test(e.details.fields.Mobile));
  await assert.rejects(svc('drivers').create({ Driver_Name: 'Test Driver Two', License_No: 'TN TEST 001' }, ctx), (e) => /already used/.test(e.details.fields.License_No));
  const two = await svc('drivers').create({ Driver_Name: 'Test Driver Two' }, ctx);
  assert.equal(two.Mobile, '');
});

test('vendor: GSTIN checked; route: name unique and KM numeric', async () => {
  const { svc } = setup();
  await assert.rejects(svc('vendors').create({ Vendor_Name: 'Test Vendor', GSTIN: '33ABCDE1234' }, ctx), (e) => /GSTIN/.test(e.details.fields.GSTIN));
  const v = await svc('vendors').create({ Vendor_Name: 'Test Vendor', GSTIN: '33abcde1234f1z5' }, ctx);
  assert.equal(v.GSTIN, '33ABCDE1234F1Z5');
  const r = await svc('routes').create({ Route_Name: 'Test Route A', Standard_KM: '12.5' }, ctx);
  assert.equal(r.Route_ID, 'RTE-0001');
  assert.equal(r.Standard_KM, 12.5);
  // Same name, From/To swapped (morning vs evening trip) is allowed…
  await svc('routes').create({ Route_Name: 'Test Route A', From_Location: 'Test Town', To_Location: 'Test Factory' }, ctx);
  await svc('routes').create({ Route_Name: 'Test Route A', From_Location: 'Test Factory', To_Location: 'Test Town' }, ctx);
  // …but the exact same name + From + To is not.
  await assert.rejects(svc('routes').create({ Route_Name: '  test   route a ', From_Location: 'test town', To_Location: 'TEST FACTORY' }, ctx),
    (e) => /same Route Name \+ From Location \+ To Location/.test(e.details.fields.Route_Name));
});

test('fuel card: vehicle must exist, number copied as snapshot', async () => {
  const { svc } = setup();
  const veh = await svc('vehicles').create({ Vehicle_No: 'TEST CARD 01' }, ctx);
  await assert.rejects(svc('fuelCards').create({ Card_Reference: 'TESTCARD1', Vehicle_ID: 'VEH-9999' }, ctx), (e) => /existing/.test(e.details.fields.Vehicle_ID));
  const c = await svc('fuelCards').create({ Card_Reference: 'testcard1', Vehicle_ID: veh.Vehicle_ID }, ctx);
  assert.equal(c.Card_ID, 'FCD-0001');
  assert.equal(c.Vehicle_No, 'TEST CARD 01');
  const unlinked = await svc('fuelCards').update(c.Card_ID, { expectedVersion: 1, Vehicle_ID: '' }, ctx);
  assert.equal(unlinked.Vehicle_No, '');
});

test('fuel card: validity dates are not part of the record', async () => {
  const { svc } = setup();
  await assert.rejects(svc('fuelCards').create({ Card_Reference: 'TESTCARD2', Valid_To: '2027-01-01' }, ctx),
    (e) => e.details.fields.Valid_To === 'is not allowed');
});

test('update needs version, checks uniqueness against others only; delete hides', async () => {
  const { svc } = setup();
  const s = svc('vehicles');
  const a = await s.create({ Vehicle_No: 'TEST A' }, ctx);
  await s.create({ Vehicle_No: 'TEST B' }, ctx);
  const same = await s.update(a.Vehicle_ID, { expectedVersion: 1, Vehicle_No: 'test a', Notes: 'Test note' }, ctx);
  assert.equal(same.Version, 2);
  await assert.rejects(s.update(a.Vehicle_ID, { expectedVersion: 2, Vehicle_No: 'TEST B' }, ctx), (e) => /already used/.test(e.details.fields.Vehicle_No));
  await assert.rejects(s.update(a.Vehicle_ID, { expectedVersion: 1, Notes: 'x' }, ctx), { code: 'CONFLICT' });
  await s.remove(a.Vehicle_ID, { ...ctx, expectedVersion: 2 });
  assert.equal((await s.list()).length, 1);
  await assert.rejects(s.get(a.Vehicle_ID), { code: 'NOT_FOUND' });
  // A deleted vehicle's number can be reused.
  assert.ok(await s.create({ Vehicle_No: 'TEST A' }, ctx));
});

test('legacy rows: dates in other formats are shown as YYYY-MM-DD; IDs continue', async () => {
  const def = getTab('drivers');
  const header = [...def.columns, ...SYSTEM_COLUMNS];
  const row = header.map((h) => ({ Driver_ID: 'DRV-0054', Driver_Name: 'Test Legacy', License_Expiry: '05-Mar-2027', Status: 'Active' }[h] || ''));
  const { svc } = setup({ Driver_Master: [header, row] });
  const [legacy] = await svc('drivers').list();
  assert.equal(legacy.License_Expiry, '2027-03-05');
  const { normalizeDate } = require('../src/utils/dates');
  assert.equal(normalizeDate('19-May-16'), '2016-05-19');
  assert.equal(normalizeDate('4-May-23'), '2023-05-04');
  const next = await svc('drivers').create({ Driver_Name: 'Test New' }, ctx);
  assert.equal(next.Driver_ID, 'DRV-0055');
});

test('list can hide inactive and is sorted by ID', async () => {
  const { svc } = setup();
  const s = svc('routes');
  await s.create({ Route_Name: 'Test R1' }, ctx);
  await s.create({ Route_Name: 'Test R2', Status: 'Inactive' }, ctx);
  // Editing a route's other fields is fine even when its name is shared.
  assert.deepEqual((await s.list()).map((r) => r.Route_ID), ['RTE-0001', 'RTE-0002']);
  assert.equal((await s.list({ includeInactive: false })).length, 1);
});

test('vehicle age helper', () => {
  assert.equal(yearsBetween('2020-12-22', '2026-12-22'), 6);
  assert.equal(yearsBetween('', '2026-12-22'), '');
  assert.equal(yearsBetween('2027-01-01', '2026-12-22'), '');
});
