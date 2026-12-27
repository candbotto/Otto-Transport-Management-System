'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { slabInfo, priceEntry, dailyPayable, nightMinutes } = require('../src/modules/overtime/overtime.rules');
const { createOvertimeService } = require('../src/modules/overtime/overtime.service');
const { createApprovalsService } = require('../src/modules/approvals/approvals.service');
const { createAuditViewer, changesOf } = require('../src/modules/audit/audit.viewer');

// Clearly fake people and vehicles. The slab rows use the wording style of OT_Slab_Master.
const NOW = new Date('2026-12-22T05:00:00Z');
const op = { userId: 'USR-OP', role: 'OPERATOR' };
const sup = { userId: 'USR-SUP', role: 'SUPERVISOR' };
const boss = { userId: 'USR-SA', role: 'SUPER_ADMIN' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => {
  const h = W(entity); const o = Array(h.length).fill('');
  Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; });
  if (h.includes('Is_Deleted')) { o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; }
  return o;
};
const CAP = 'Max OT cap (S.No 1-7): Rs.400 or one day salary, whichever is higher.';
const SLABS = [
  { Slab_ID: 'OT-001', OT_Category: 'Bus OT - Replacement - Up to 50 KM', Rate_Type: 'Per Trip', OT_Rate: '₹ 75.00', Remarks: `Up to 50 KM. ${CAP}` },
  { Slab_ID: 'OT-002', OT_Category: 'Bus OT - Replacement - Above 50 KM', Rate_Type: 'Per Trip', OT_Rate: '₹ 100.00', Remarks: `Above 50 KM. ${CAP}` },
  { Slab_ID: 'OT-005', OT_Category: 'Bus - Night OT - 10.30 PM Trip', From_Hours: '22:30', Rate_Type: 'Per Trip', OT_Rate: '₹ 150.00', Remarks: CAP },
  { Slab_ID: 'OT-006', OT_Category: 'Bus - Night OT - 12.30 AM Trip', From_Hours: '00:30', Rate_Type: 'Per Trip', OT_Rate: '₹ 225.00', Remarks: CAP },
  { Slab_ID: 'OT-007', OT_Category: 'Bus - Night OT - 4.30 AM Trip', From_Hours: '04:30', Rate_Type: 'One Day Salary', OT_Rate: '', Remarks: `Paid as one day salary. ${CAP}` },
  { Slab_ID: 'OT-010', OT_Category: 'Car - Evening Duty - Up to 30 KM', From_Hours: '19:30', Rate_Type: 'Per Trip', OT_Rate: '₹ 50.00', Remarks: `No OT if vehicle reaches factory before 8.30 PM. ${CAP}` },
  { Slab_ID: 'OT-013', OT_Category: 'Tractor - Water Loads Beyond 8 per Day', Rate_Type: 'Per Trip', OT_Rate: '₹ 40.00', Remarks: `Rs.40 per load beyond 8. ${CAP}` },
  { Slab_ID: 'OT-014', OT_Category: 'Maximum OT Cap', Rate_Type: 'Maximum Cap', OT_Rate: '₹ 400.00', Remarks: 'Maximum OT for one trip.' },
  { Slab_ID: 'OT-017', OT_Category: 'Goods Vehicle Outstation - Food', Rate_Type: 'Per Meal (BF/LU/DI)', OT_Rate: '₹ 100.00', Remarks: 'Per time.' },
].map((s) => ({ Currency: 'INR', Effective_From: '01-Jun-2023', Status: 'Active', ...s }));

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    User_Master: [W('users'), row('users', { User_ID: 'USR-OP', Username: 'op', Display_Name: 'Test Operator' }), row('users', { User_ID: 'USR-SUP', Username: 'sup', Display_Name: 'Test Supervisor' })],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Vehicle_Type: 'Bus' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Employee_ID: '9001', Driver_Name: 'TESTDRIVER ONE' }), row('drivers', { Driver_ID: 'DRV-9002', Employee_ID: '9002', Driver_Name: 'TESTDRIVER TWO' })],
    OT_Slab_Master: [W('otSlabs'), ...SLABS.map((s) => row('otSlabs', s))],
    OT_Transactions: [W('overtime')],
    Approvals: [W('approvals')],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return { sheets, db, ot: createOvertimeService({ db, clock: () => NOW }), ap: createApprovalsService({ db, clock: () => NOW }) };
}
const base = { OT_Date: '2026-12-10', Driver_ID: 'DRV-9001', Vehicle_ID: 'VEH-9001' };

test('overtime rules are read from the slab wording', () => {
  const s = slabInfo(SLABS[0]);
  assert.equal(s.rate, 75); assert.equal(s.kmMax, 50); assert.equal(s.capped, true);
  assert.equal(slabInfo(SLABS[1]).kmAbove, 50);
  assert.equal(slabInfo(SLABS[4]).salary, true);
  assert.equal(slabInfo(SLABS[5]).backAfter, '20:30');
  assert.equal(slabInfo(SLABS[6]).beyond, 8);
  assert.equal(slabInfo(SLABS[6]).unit, 'loads');
  assert.equal(slabInfo(SLABS[7]).isCap, true);
  assert.equal(slabInfo(SLABS[8]).unit, 'meals');
  assert.equal(slabInfo(SLABS[8]).capped, false);
  assert.equal(slabInfo(SLABS[0]).effectiveFrom, '2023-06-01');
  assert.ok(nightMinutes('00:30') > nightMinutes('22:30'));
  assert.ok(nightMinutes('07:00') < nightMinutes('19:30'));
});

test('overtime pricing checks KM band, start time, back time, loads and salary', () => {
  const [b50, a50, , n1230, salary, eve, tractor] = SLABS.map(slabInfo);
  const d = '2026-12-10';
  assert.equal(priceEntry(b50, { date: d, km: 40 }).amount, 75);
  assert.ok(priceEntry(b50, { date: d, km: 60 }).errors.Trip_KM);
  assert.ok(priceEntry(a50, { date: d, km: 50 }).errors.Trip_KM);
  assert.equal(priceEntry(a50, { date: d, km: 51, quantity: 2 }).amount, 200);
  assert.ok(priceEntry(n1230, { date: d, start: '23:00' }).errors.Start_Time);
  assert.equal(priceEntry(n1230, { date: d, start: '00:45' }).amount, 225);
  assert.ok(priceEntry(salary, { date: d, start: '04:30' }).errors.Day_Salary);
  assert.equal(priceEntry(salary, { date: d, start: '04:30', salary: 650, quantity: 3 }).amount, 650);
  assert.ok(priceEntry(eve, { date: d, km: 20, start: '19:45', back: '20:10' }).errors.Back_Time);
  assert.equal(priceEntry(eve, { date: d, km: 20, start: '19:45', back: '21:00' }).amount, 50);
  assert.ok(priceEntry(tractor, { date: d, quantity: 8 }).errors.Quantity);
  const t = priceEntry(tractor, { date: d, quantity: 12 });
  assert.equal(t.paidQty, 4); assert.equal(t.amount, 160);
  assert.ok(priceEntry(b50, { date: '2023-01-01', km: 10 }).errors.Applied_Slab_ID); // before Effective_From
});

test('daily cap: ₹400 or the day salary, whichever is higher, per driver per day; food is outside the cap', () => {
  const slabs = new Map(SLABS.map(slabInfo).map((s) => [s.id, s]));
  const e = (amt, slab, extra = {}) => ({ Driver_ID: 'DRV-9001', OT_Date: '2026-12-10', Calculated_OT_Amount: amt, Applied_Slab_ID: slab, ...extra });
  let [d] = dailyPayable([e(225, 'OT-006'), e(150, 'OT-005'), e(100, 'OT-002'), e(200, 'OT-017')], slabs, 400);
  assert.equal(d.gross, 675); assert.equal(d.capCut, 75); assert.equal(d.payable, 600);
  [d] = dailyPayable([e(225, 'OT-006'), e(150, 'OT-005'), e(100, 'OT-002', { Day_Salary: 700 })], slabs, 400);
  assert.equal(d.cap, 700); assert.equal(d.capCut, 0); assert.equal(d.payable, 475);
});

test('overtime entry: priced by the server, pending, no duplicates, locked once approved', async () => {
  const { ot, ap, sheets } = setup();
  const a = await ot.create({ ...base, Applied_Slab_ID: 'ot-006', Start_Time: '0:45' }, op);
  assert.equal(a.Applied_Rate, 225); assert.equal(a.Calculated_OT_Amount, 225);
  assert.equal(a.Approval_Status, 'Pending'); assert.equal(a.Driver_Name, 'TESTDRIVER ONE'); assert.equal(a.Start_Time, '00:45');
  assert.match(a.OT_Category, /12.30 AM/);
  await assert.rejects(ot.create({ ...base, Applied_Slab_ID: 'OT-006', Start_Time: '00:45' }, op), { code: 'DUPLICATE_ENTRY' });
  await assert.rejects(ot.create({ ...base, Applied_Slab_ID: 'OT-014' }, op), (e) => Boolean(e.details.fields.Applied_Slab_ID));
  await assert.rejects(ot.create({ ...base, Applied_Slab_ID: 'OT-999' }, op), (e) => Boolean(e.details.fields.Applied_Slab_ID));
  await assert.rejects(ot.create({ ...base, Applied_Slab_ID: 'OT-001', Calculated_OT_Amount: 999 }, op), (e) => Boolean(e.details.fields.Calculated_OT_Amount));
  const edited = await ot.update(a.OT_ID, { Start_Time: '01:00', expectedVersion: 1 }, op);
  assert.equal(edited.Start_Time, '01:00');

  // the operator cannot approve; the supervisor can, but not their own entry
  await assert.rejects(ap.decide({ action: 'approve', items: [{ id: a.OT_ID, version: 2 }] }, op), /cannot approve/);
  const own = await ot.create({ ...base, Driver_ID: 'DRV-9002', Applied_Slab_ID: 'OT-001', Trip_KM: 30 }, sup);
  const r1 = await ap.decide({ action: 'approve', items: [{ id: a.OT_ID, version: 2 }, { id: own.OT_ID, version: 1 }] }, sup);
  assert.deepEqual(r1.done, [a.OT_ID]);
  assert.match(r1.failed[0].message, /your own entry/);
  const locked = await ot.get(a.OT_ID);
  assert.equal(locked.Approval_Status, 'Approved'); assert.equal(locked.Approved_By, 'USR-SUP');
  await assert.rejects(ot.update(a.OT_ID, { Remarks: 'x', expectedVersion: locked.Version }, op), /locked/);
  await assert.rejects(ot.remove(a.OT_ID, { ...op, expectedVersion: locked.Version }), /locked/);
  // stale version and wrong state are reported, not applied
  const r2 = await ap.decide({ action: 'approve', items: [{ id: a.OT_ID, version: locked.Version }] }, sup);
  assert.match(r2.failed[0].message, /already approved/);
  // reject needs a reason; the operator's fix makes it pending again
  await assert.rejects(ap.decide({ action: 'reject', items: [{ id: own.OT_ID, version: 1 }] }, boss), /reason/);
  await ap.decide({ action: 'reject', items: [{ id: own.OT_ID, version: 1 }], comment: 'KM looks wrong' }, boss); // Super Admin may decide any entry
  const rej = await ot.get(own.OT_ID);
  assert.equal(rej.Approval_Status, 'Rejected'); assert.equal(rej.Approval_Comment, 'KM looks wrong');
  const fixed = await ot.update(own.OT_ID, { Trip_KM: 20, expectedVersion: rej.Version }, sup);
  assert.equal(fixed.Approval_Status, 'Pending'); assert.equal(fixed.Approval_Comment, '');
  // reopen
  await ap.decide({ action: 'reopen', items: [{ id: a.OT_ID, version: locked.Version }] }, sup);
  assert.equal((await ot.get(a.OT_ID)).Approval_Status, 'Pending');
  // history in the Approvals tab
  const h = await ap.history({ entity: 'overtime', record: a.OT_ID });
  assert.deepEqual(h.data.map((x) => x.Status).sort(), ['Approved', 'Reopened']);
  assert.equal(h.data[0].Decided_By_Name, 'Test Supervisor');
  // list for approvers
  const pend = await ap.list({ status: 'Pending' }, sup);
  assert.equal(pend.counts.Pending, 2);
  const mine = pend.data.find((x) => x.id === own.OT_ID);
  assert.equal(mine.ownEntry, true); assert.equal(mine.canDecide, false);
  assert.equal(pend.data.find((x) => x.id === a.OT_ID).enteredBy, 'Test Operator');
  assert.deepEqual(await ap.pendingCounts(), { overtime: 2, maintenance: 0 });
});

test('overtime report: approved only, daily cap applied, pending shown apart', async () => {
  const { ot, ap } = setup();
  const x = await ot.create({ ...base, Applied_Slab_ID: 'OT-006', Start_Time: '00:45' }, op);
  const y = await ot.create({ ...base, Applied_Slab_ID: 'OT-005', Start_Time: '22:30' }, op);
  const z = await ot.create({ ...base, Applied_Slab_ID: 'OT-017', Quantity: 2 }, op);
  await ot.create({ ...base, OT_Date: '2026-12-11', Applied_Slab_ID: 'OT-001', Trip_KM: 20 }, op); // stays pending
  await ap.decide({ action: 'approve', items: [x, y, z].map((r) => ({ id: r.OT_ID, version: 1 })) }, sup);
  const rep = await ot.report({ month: '2026-12' });
  assert.equal(rep.cap, 400);
  const d = rep.drivers[0];
  assert.equal(d.Employee_ID, '9001');
  assert.equal(d.gross, 575); assert.equal(d.capCut, 0); assert.equal(d.payable, 575);
  assert.equal(d.pendingCount, 1); assert.equal(d.pendingAmount, 75);
  assert.equal(rep.totals.payable, 575);
  assert.equal(rep.byRule.length, 3);
  await assert.rejects(ot.report({ month: '2026-13' }), /month/);
  const list = await ot.list({ status: 'Pending' });
  assert.equal(list.total, 1);
  assert.equal(list.data[0].Employee_ID, '9001');
  const hints = await ot.hints({ driver: 'DRV-9001' });
  assert.equal(hints.Vehicle_ID, 'VEH-9001');
});

test('audit viewer: newest first, filters and field-by-field changes', async () => {
  const { ot, db } = setup();
  const a = await ot.create({ ...base, Applied_Slab_ID: 'OT-001', Trip_KM: 20 }, op);
  await ot.update(a.OT_ID, { Trip_KM: 30, expectedVersion: 1 }, op);
  const viewer = createAuditViewer({ db });
  const res = await viewer.list({ entity: 'overtime' });
  assert.equal(res.total, 2);
  const upd = res.data.find((r) => r.Action === 'UPDATE');
  assert.ok(upd.changes.some((c) => c.field === 'Trip_KM' && String(c.after) === '30'));
  assert.equal(upd.User_Name, 'Test Operator');
  assert.equal(upd.Entity_Label, 'Overtime');
  assert.ok(res.options.entities.some((o) => o.value === 'overtime'));
  const one = await viewer.get(upd.Audit_ID);
  assert.ok(one.before && one.after);
  assert.equal((await viewer.list({ action: 'CREATE', q: 'OT-001' })).total, 1);
  assert.deepEqual(changesOf('DELETE', {}, {}), [{ field: 'Is_Deleted', before: 'FALSE', after: 'TRUE' }]);
});

test('overtime: start and end KM give the trip KM used for the KM band', async () => {
  const { ot } = setup();
  const a = await ot.create({ ...base, Applied_Slab_ID: 'OT-002', Start_KM: 1000, End_KM: 1065 }, op);
  assert.equal(a.Trip_KM, 65); assert.equal(a.Start_KM, 1000); assert.equal(a.End_KM, 1065);
  assert.equal(a.Calculated_OT_Amount, 100);
  await assert.rejects(ot.create({ ...base, Driver_ID: 'DRV-9002', Applied_Slab_ID: 'OT-002', Start_KM: 1000, End_KM: 1030 }, op), (e) => Boolean(e.details.fields.Trip_KM));
  await assert.rejects(ot.create({ ...base, Driver_ID: 'DRV-9002', Applied_Slab_ID: 'OT-002', Start_KM: 1000, End_KM: 990 }, op), (e) => Boolean(e.details.fields.End_KM));
  const b = await ot.update(a.OT_ID, { End_KM: 1080, expectedVersion: 1 }, op);
  assert.equal(b.Trip_KM, 80);
});

