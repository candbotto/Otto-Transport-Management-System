'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createDocumentSync, sheetDate, plateKey } = require('../src/modules/reports/documentSync.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-23T01:00:00Z');
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };
const VH = ['S NO', 'VEHICLE NO', 'FC NO', 'FC DUE DATE', 'INSURANCE NO', 'INS DUE DATE', 'TAX DUE DATE', 'PERMIT DUE DATE', 'PCC DUE DATE'];
const DH = ['S NO', 'EMP CODE', 'DRIVER NAME', 'LIC NO', 'LIC DUE DATE'];

function setup(reminderTabs) {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'XX 09 AB 0001', FC_Expiry: '2026-01-01', Insurance_Expiry: '2027-07-18' }), row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'XX 09 AB 0002' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'TESTDRIVER ONE', License_No: 'TN0000000001', License_Expiry: '2026-07-01' })],
  });
  const source = createFakeSheets(reminderTabs);
  const db = createDb({ client: sheets, clock: () => NOW });
  return { db, sync: createDocumentSync({ db, source, clock: () => NOW }) };
}

test('document sync: date formats and plate matching', () => {
  assert.equal(sheetDate('18-Aug-2027'), '2027-08-18');
  assert.equal(sheetDate('24-SEPT-2025'), '2025-09-24');
  assert.equal(sheetDate('1/5/2027'), '2027-01-05'); // month/day/year, as the Google Form writes it
  assert.equal(sheetDate('Data not provided by Transport'), null);
  assert.equal(sheetDate('31-Feb-2027'), null);
  assert.equal(plateKey('XX 9 AB 1'), plateKey('XX09AB0001'));
});

test('document sync: reminder sheet is the master; blanks never erase; only changes are written', async () => {
  const { db, sync } = setup({
    Vehicles: [VH,
      ['1', 'XX09AB0001', 'x', '10-Apr-2027', 'y', '18-Jul-2027', '31-Mar-2027', '', 'Data not provided by Transport'],
      ['2', 'XX 9 AB 2', '', '5-May-2028', '', '', '', '22-Jun-2099', '12-Feb-2027'],
      ['3', 'XX 09 ZZ 9999', '', '1-Jan-2027', '', '', '', '', '']],
    'DL Renewal': [DH, ['1', '9001', 'T ONE', 'TN0000000002', '21-Jul-2031'], ['2', '7777', 'NOT IN MASTER', 'TN9', '1-Jan-2030']],
  });
  const r = await sync.run({ trigger: 'manual' });
  assert.equal(r.ok, true);
  assert.deepEqual([r.vehicles.matched, r.vehicles.changed, r.vehicles.fields], [2, 2, 5]); // FC + tax on 0001 (insurance same); FC, permit, PUC on 0002
  assert.deepEqual(r.vehicles.notInMaster, ['XX09ZZ9999']);
  const v = Object.fromEntries((await db.repo('vehicles').findAll({ fresh: true })).map((x) => [x.Vehicle_ID, x]));
  assert.deepEqual([v['VEH-9001'].FC_Expiry, v['VEH-9001'].Road_Tax_Expiry, v['VEH-9001'].Insurance_Expiry, v['VEH-9001'].PUC_Expiry], ['2027-04-10', '2027-03-31', '2027-07-18', '']);
  assert.deepEqual([v['VEH-9002'].Permit_Expiry, v['VEH-9002'].PUC_Expiry], ['2099-06-22', '2027-02-12']);
  assert.equal(String(v['VEH-9001'].Updated_By), 'DOC-SYNC');
  const d = (await db.repo('drivers').findAll({ fresh: true }))[0];
  assert.deepEqual([d.License_Expiry, d.License_No], ['2031-07-21', 'TN0000000002']);
  assert.deepEqual([r.drivers.matched, r.drivers.changed], [1, 1]);
  const again = await sync.run({ trigger: 'manual' });
  assert.deepEqual([again.vehicles.changed, again.drivers.changed], [0, 0]); // nothing new → nothing written
  assert.equal(sync.status().ok, true);
});

test('document sync: a sheet OTMS cannot open is reported, nothing changes', async () => {
  const { db } = setup({});
  const denied = { getValues: async () => { const e = new Error('The caller does not have permission'); e.status = 403; throw e; } };
  const sync = createDocumentSync({ db, source: denied, clock: () => NOW });
  const r = await sync.run();
  assert.equal(r.ok, false);
  assert.match(r.message, /Share it \(Viewer\)/);
  const none = createDocumentSync({ db, source: null, clock: () => NOW });
  assert.match((await none.run()).message, /REMINDER_SHEET_ID/);
});
