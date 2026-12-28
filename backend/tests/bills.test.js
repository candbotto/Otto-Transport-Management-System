'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createBillsService, jobStatus } = require('../src/modules/bills/bills.service');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service');

// Clearly fake people, vehicles and figures.
const NOW = new Date('2026-12-27T05:00:00Z');
const op = { userId: 'USR-OP', role: 'OPERATOR' };
const l1 = { userId: 'USR-L1', role: 'MANAGER' };
const l2 = { userId: 'USR-L2', role: 'MANAGER' };
const l3 = { userId: 'USR-L3', role: 'APPROVER' };
const admin = { userId: 'USR-AD', role: 'ADMIN' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => {
  const h = W(entity); const o = Array(h.length).fill('');
  Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; });
  o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1;
  return o;
};

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Approvals: [W('approvals')],
    User_Master: [W('users'), ...[['USR-OP', 'Test Operator'], ['USR-L1', 'Test Manager Fleet'], ['USR-L2', 'Test Manager Admin'], ['USR-L3', 'Test Head'], ['USR-AD', 'Test Admin']]
      .map(([id, n]) => row('users', { User_ID: id, Username: id.toLowerCase(), Display_Name: n }))],
    App_Settings: [W('settings'), ...[1, 2, 3].map((n) => row('settings', { Setting_ID: `SET-90${n}`, Setting_Key: `approvalLevel${n}User`, Setting_Value: `USR-L${n}` }))],
    Monthly_Bills: [W('bills')], Bill_Documents: [W('billDocs')], FASTag_Transactions: [W('fastag')],
    Food_Allowance: [W('food'),
      row('food', { Food_ID: 'FD-1', Allowance_Date: '2026-11-03', Driver_Name: 'TESTDRIVER ONE', Purpose_Of_Work: 'Night duty', Allowance_Amount: 4500 }),
      row('food', { Food_ID: 'FD-2', Allowance_Date: '2026-11-20', Driver_Name: 'TESTDRIVER ONE', Purpose_Of_Work: 'Night duty', Allowance_Amount: 3600 })], Cleaning_Transactions: [W('cleaning')], Duty_Allocations: [W('duties'), row('duties', { Duty_ID: 'DTY-1', Duty_Date: '2026-12-28', Duty: 'Scrap loadman lunch', Slot: 1, Driver_Name: 'TESTDRIVER ONE', Vehicle_No: 'TEST 01 A 0001' }), row('duties', { Duty_ID: 'DTY-2', Duty_Date: '2026-12-29', Duty: 'LEAVE', Slot: 0, Driver_Name: 'TESTDRIVER TWO' })],
    Month_Locks: [W('monthLocks')],
    Fuel_Transactions: [W('fuel'),
      row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-11-03', Vehicle_No: 'TEST 01 A 0001', Quantity: 50, Total_Amount: 4500, Odometer_KM: 1000 }),
      row('fuel', { Fuel_ID: 'FUL-2', Transaction_Date: '2026-11-20', Vehicle_No: 'TEST 01 A 0001', Quantity: 40, Total_Amount: 3600, Odometer_KM: 900 })],
    Trip_Transactions: [W('trips'), row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-11-03', Vehicle_No: 'TEST 01 A 0001', Start_KM: 100, Closing_KM: 140, Total_KM: 40 })],
    OT_Transactions: [W('overtime'), row('overtime', { OT_ID: 'OT-1', OT_Date: '2026-11-05', Driver_Name: 'TESTDRIVER ONE', Calculated_OT_Amount: 75, Approval_Status: 'Pending' })],
    Maintenance_Transactions: [W('maintenance'),
      row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-11-04', Vehicle_No: 'TEST 01 A 0001', Total_Amount: 2000, Bill_No: 'B1', Created_At: '2026-11-04T10:00:00+05:30' }),
      row('maintenance', { Maintenance_ID: 'MNT-2', Maintenance_Date: '2026-12-27', Vehicle_No: 'TEST 01 A 0001', Total_Amount: 900, Bill_No: 'B2', Created_At: '2026-12-27T09:00:00+05:30' })],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  // A fake Google Drive: keeps the uploaded bytes in memory.
  const files = new Map();
  const drive = { enabled: true, async upload({ path, name, mimeType, bytes }) { const id = `FILE-${files.size + 1}`; files.set(id, { path, name, mimeType, bytes }); return { id }; },
    async download(id) { return files.get(id); } };
  return { db, files, bills: createBillsService({ db, clock: () => NOW, drive }), ap: createApprovalsService({ db, clock: () => NOW }) };
}
const PDF = { mimeType: 'application/pdf', fileName: 'copy.pdf', data: Buffer.from('%PDF-1.4 fake test copy').toString('base64') };
/** Attaches every required document of a bill (fake files). */
async function attachRequired(bills, module, month) {
  for (const d of (await bills.get(module, month, op)).docs.filter((x) => x.required)) await bills.attach(module, month, { ...PDF, type: d.type }, op);
}

test('bill goes Manager – Fleet → Sr. Manager – Admin → Factory Head, then locks the month', async () => {
  const { db, bills } = setup();
  await assert.rejects(() => bills.send({ module: 'fuel', month: '2026-11' }, op), /Unknown module/, 'fuel is no longer sent for approval');
  await assert.rejects(() => bills.send({ module: 'food', month: '2026-11' }, op), /Attach first: Gate entry register/);
  await attachRequired(bills, 'food', '2026-11');
  const sent = await bills.send({ module: 'food', month: '2026-11' }, op);
  assert.equal(sent.stage, 'L1');
  assert.equal(sent.entries, 2);
  assert.equal(sent.amount, undefined, 'data entry does not see the amount');

  // Level 2 and the Factory Head cannot jump the queue; data entry cannot approve.
  await assert.rejects(() => bills.decide({ module: 'food', month: '2026-11', version: sent.version, action: 'approve' }, l2), /waiting for Test Manager Fleet/);
  await assert.rejects(() => bills.decide({ module: 'food', month: '2026-11', version: sent.version, action: 'approve' }, l3), /level 1/);

  let b = await bills.decide({ module: 'food', month: '2026-11', version: sent.version, action: 'approve', comment: 'ok' }, l1);
  assert.equal(b.stage, 'L2');
  assert.equal(b.amount, 8100);
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'approve' }, l2);
  assert.equal(b.stage, 'L3', 'after both managers it goes to the Factory Head by itself');
  assert.equal(b.waitingFor, 'Test Head');
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'approve' }, l3);
  assert.equal(b.stage, 'Approved');
  assert.deepEqual(b.steps.map((s) => s.by), ['Test Manager Fleet', 'Test Manager Admin', 'Test Head']);

  // Food of November is locked; fuel and trips (no longer in bills) are not.
  await assert.rejects(() => db.repo('food').update('FD-1', { Remarks: 'x' }, { userId: 'USR-OP', expectedVersion: 1 }), /bill for this module is approved/);
  await db.repo('trips').update('TRP-1', { Remarks: 'ok' }, { userId: 'USR-OP', expectedVersion: 1 });
  await db.repo('fuel').update('FUL-1', { Remarks: 'ok' }, { userId: 'USR-OP', expectedVersion: 1 });

  // Signoff for prints, and Admin reopen.
  const so = await bills.signoff('food', '2026-11');
  assert.equal(so.steps[2].name, 'Test Head');
  await assert.rejects(() => bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'reopen', comment: 'fix' }, l1), /Only an Admin/);
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'reopen', comment: 'wrong rate' }, admin);
  assert.equal(b.stage, 'Rejected');
  await db.repo('food').update('FD-1', { Remarks: 'fixed' }, { userId: 'USR-OP', expectedVersion: 1 });
});

test('send back needs a reason, and Admin override is recorded', async () => {
  const { bills } = setup();
  await attachRequired(bills, 'food', '2026-11');
  let b = await bills.send({ module: 'food', month: '2026-11' }, op);
  await assert.rejects(() => bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'reject' }, l1), /reason/);
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'reject', comment: 'trip missing' }, l1);
  assert.equal(b.stage, 'Rejected');
  assert.equal(b.rejected.reason, 'trip missing');
  b = await bills.send({ module: 'food', month: '2026-11' }, op);
  assert.equal(b.stage, 'L1');
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'approve' }, admin);
  assert.equal(b.stage, 'L2');
  assert.match(b.steps[0].comment, /override by Test Admin for level 1/);
});

test('pending overtime and job cards stop a bill from being sent', async () => {
  const { bills, ap } = setup();
  await assert.rejects(() => bills.send({ module: 'overtime', month: '2026-11' }, op), /waiting for approval/);
  const pend = await ap.list({ entity: 'overtime' }, l1);
  await ap.decide({ entity: 'overtime', action: 'approve', items: [{ id: 'OT-1', version: pend.data[0].version }] }, l1);
  await attachRequired(bills, 'overtime', '2026-11');
  const b = await bills.send({ module: 'overtime', month: '2026-11' }, op);
  assert.equal(b.stage, 'L1');

  // Maintenance: entries before 27 Dec 2026 count as approved; new ones are job cards waiting.
  assert.equal(jobStatus({ Created_At: '2026-11-04T10:00:00+05:30' }), 'Approved');
  assert.equal(jobStatus({ Created_At: '2026-12-27T09:00:00+05:30' }), 'Pending');
  await attachRequired(bills, 'maintenance', '2026-11');
  await bills.send({ module: 'maintenance', month: '2026-11' }, op);
  await attachRequired(bills, 'maintenance', '2026-12');
  await assert.rejects(() => bills.send({ module: 'maintenance', month: '2026-12' }, op), /job card/);
  const cards = await ap.list({ entity: 'maintenance' }, l1);
  assert.equal(cards.counts.Pending, 1);
  await ap.decide({ entity: 'maintenance', action: 'approve', items: [{ id: 'MNT-2', version: cards.data[0].version }] }, l1);
  const m = await bills.send({ module: 'maintenance', month: '2026-12' }, op);
  assert.equal(m.stage, 'L1');
});

test('list shows each approver only what waits for them', async () => {
  const { bills } = setup();
  await attachRequired(bills, 'food', '2026-11');
  await bills.send({ module: 'food', month: '2026-11' }, op);
  const mine1 = await bills.list({ view: 'mine' }, l1);
  assert.deepEqual(mine1.data.map((x) => x.module), ['food']);
  assert.equal(mine1.waitingForMe, 1);
  const mine2 = await bills.list({ view: 'mine' }, l2);
  assert.equal(mine2.data.length, 0);
  const all = await bills.list({}, op);
  assert.ok(all.data.find((x) => x.module === 'overtime' && x.stage === 'None' && x.canSend));
  assert.ok(!all.data.some((x) => ['trips', 'fuel', 'fastag'].includes(x.module)), 'trips, fuel and FASTag are not bills any more');
  assert.ok(all.data.every((x) => x.amount === undefined));
});

test('weekly duty plan: send to approve, three levels, locked until sent back or reopened', async () => {
  const { db, bills } = setup();
  await assert.rejects(() => bills.send({ module: 'duties', month: '2026-12-29' }, op), /Monday/);
  await assert.rejects(() => bills.send({ module: 'duties', month: '2027-01-04' }, op), /not saved yet/);
  let b = await bills.send({ module: 'duties', month: '2026-12-28' }, op);
  assert.equal(b.stage, 'L1');
  assert.equal(b.entries, 1, 'leave rows are not duties');
  // The week is locked: no new duty, no change; another week is free.
  await assert.rejects(() => db.repo('duties').insert({ Duty_Date: '2026-12-30', Duty: 'Friday Namaz', Slot: 1, Driver_Name: 'X' }, { userId: 'USR-OP' }), /duty plan for the week of 2026-12-28 has been sent/);
  await db.repo('duties').insert({ Duty_Date: '2027-01-05', Duty: 'Friday Namaz', Slot: 1, Driver_Name: 'X' }, { userId: 'USR-OP' });
  for (const who of [l1, l2, l3]) b = await bills.decide({ module: 'duties', month: '2026-12-28', version: b.version, action: 'approve' }, who);
  assert.equal(b.stage, 'Approved');
  const mine = await bills.list({ from: '2026-12', to: '2026-12' }, admin);
  assert.ok(mine.data.find((x) => x.module === 'duties' && x.month === '2026-12-28' && x.week));
  b = await bills.decide({ module: 'duties', month: '2026-12-28', version: b.version, action: 'reopen', comment: 'change Friday' }, admin);
  await db.repo('duties').insert({ Duty_Date: '2026-12-30', Duty: 'Friday Namaz', Slot: 1, Driver_Name: 'X' }, { userId: 'USR-OP' });
});

test('bell: each person sees what waits for them, and the sender hears back', async () => {
  const { bills } = setup();
  await attachRequired(bills, 'food', '2026-11');
  let b = await bills.send({ module: 'food', month: '2026-11' }, op);
  const ids = async (who) => (await bills.notifications(who)).data.map((n) => `${n.kind}:${n.title}`);
  assert.deepEqual(await ids(l1), ['waiting:Food allowance Nov 2026 is waiting for your approval']);
  assert.deepEqual(await ids(l2), [], 'level 2 hears nothing until level 1 approves');
  assert.deepEqual(await ids(op), [], 'nothing for the sender while it is moving');
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'approve' }, l1);
  assert.deepEqual(await ids(l1), []);
  const n2 = (await bills.notifications(l2)).data;
  assert.equal(n2.length, 1);
  assert.match(n2[0].text, /Approved by Test Manager Fleet/);
  assert.match(n2[0].link, /module=food&month=2026-11/);
  b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'reject', comment: 'odometer' }, l2);
  const back = (await bills.notifications(op)).data;
  assert.equal(back[0].kind, 'rejected');
  assert.match(back[0].text, /Test Manager Admin: odometer/);
  assert.equal((await bills.notifications(admin)).data[0].kind, 'rejected', 'admins see it too');
  b = await bills.send({ module: 'food', month: '2026-11' }, op);
  for (const who of [l1, l2, l3]) b = await bills.decide({ module: 'food', month: '2026-11', version: b.version, action: 'approve' }, who);
  assert.deepEqual(await ids(op), ['approved:Food allowance Nov 2026 is fully approved']);
});

test('bill documents: types per bill, photo or PDF only, saved in Drive by month and module, admins remove', async () => {
  const { bills, files } = setup();
  const d = (await bills.get('overtime', '2026-11', op)).docs;
  assert.deepEqual(d.map((x) => [x.label, x.required]), [['Vehicle entry pass', true], ['Gate entry register', true], ['GPS data', false]]);
  assert.deepEqual((await bills.get('cleaning', '2026-11', op)).docs.map((x) => x.label), ['Gate entry register', 'Alcohol check report']);
  assert.deepEqual((await bills.get('maintenance', '2026-11', op)).docs.map((x) => x.label), ['Maintenance bill copy']);
  assert.deepEqual((await bills.get('duties', '2026-12-28', op)).docs, [], 'the duty plan takes no documents');
  await assert.rejects(() => bills.attach('overtime', '2026-11', { ...PDF, type: 'alcohol-report' }, op), /take: Vehicle entry pass/);
  await assert.rejects(() => bills.attach('overtime', '2026-11', { ...PDF, type: 'entry-pass', mimeType: 'application/zip' }, op), /photo or PDF/);
  await assert.rejects(() => bills.attach('overtime', '2026-11', { type: 'entry-pass', mimeType: 'image/jpeg', data: '' }, op), /Choose a file/);
  const r = await bills.attach('overtime', '2026-11', { type: 'gps', mimeType: 'text/csv', fileName: 'gps.csv', data: Buffer.from('lat,lng').toString('base64') }, op);
  assert.equal(files.get('FILE-1').path.join('/'), '2026-11/Overtime');
  assert.equal(r.docs.find((x) => x.type === 'gps').files[0].name, 'gps.csv');
  const f = await bills.docFile(r.id);
  assert.equal(Buffer.from(f.bytes).toString(), 'lat,lng');
  await assert.rejects(() => bills.removeDoc(r.id, op), /Only an Admin/);
  const after = await bills.removeDoc(r.id, admin);
  assert.equal(after.docs.find((x) => x.type === 'gps').files.length, 0);
  // Once sent, data entry cannot add more until it is sent back.
  await attachRequired(bills, 'food', '2026-11');
  await bills.send({ module: 'food', month: '2026-11' }, op);
  await assert.rejects(() => bills.attach('food', '2026-11', { ...PDF, type: 'gps' }, op), /already sent/);
  await bills.attach('food', '2026-11', { ...PDF, type: 'gps' }, admin);
});

test('bill documents inside OTMS: a 1.2 MB file is kept in pieces and comes back the same', async () => {
  const { createDocStore } = require('../src/services/docstore.service');
  const { memoryStore } = require('../src/modules/storage/backup.service');
  const store = memoryStore();
  const docs = createDocStore({ store });
  const bytes = new Uint8Array(1_200_000).map((_, i) => i % 251);
  const { id } = await docs.upload({ path: ['2026-11', 'Overtime'], name: 'x.pdf', mimeType: 'application/pdf', bytes });
  assert.equal((await store.list({ prefix: `docfile-data:${id}:` })).size, 3, '500 KB pieces');
  const back = await docs.download(id);
  assert.equal(back.mimeType, 'application/pdf');
  assert.deepEqual(Buffer.from(back.bytes), Buffer.from(bytes));
  assert.deepEqual(await docs.usage(), { files: 1, bytes: 1_200_000 });
  await assert.rejects(() => docs.download('NOPE'), /not in OTMS storage/);
});
