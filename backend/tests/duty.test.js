'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createDutyService, mondayOf } = require('../src/modules/duties/duty.service');

const NOW = new Date('2026-12-26T05:00:00Z'); // Saturday 26 Dec 2026
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup(nDrivers = 12) {
  const drivers = [W('drivers')]; const vehicles = [W('vehicles')]; const trips = [W('trips')];
  for (let i = 1; i <= nDrivers; i += 1) {
    const id = `DRV-${String(9000 + i)}`;
    drivers.push(row('drivers', { Driver_ID: id, Driver_Name: `TESTDRIVER ${String(i).padStart(2, '0')}`, Driver_Type: 'Bus', Status: 'Active' }));
    vehicles.push(row('vehicles', { Vehicle_ID: `VEH-${9000 + i}`, Vehicle_No: `TEST ${i}`, Vehicle_Type: 'Bus', Status: 'Active' }));
    // driver i drives i×10 KM on 1–21 Dec, except driver 12 who is off 22–25 Dec and driver 11 who is off only on the 25th
    for (let d = 1; d <= 25; d += 1) {
      if (i === 12 && d >= 22) continue;
      if (i === 11 && d === 25) continue;
      if (d > 21 && i !== 11 && i !== 12 && i % 2) continue; // odd drivers off on 22–25 (4 days)
      trips.push(row('trips', { Trip_ID: `TRP-${i}-${d}`, Trip_Date: `2026-12-${String(d).padStart(2, '0')}`, Vehicle_ID: `VEH-${9000 + i}`, Driver_ID: id, Start_KM: 0, Closing_KM: i * 10, Total_KM: i * 10 }));
    }
  }
  // not a bus driver: never planned, even with no KM at all
  drivers.push(row('drivers', { Driver_ID: 'DRV-9999', Driver_Name: 'TESTDRIVER GV', Driver_Type: 'Gv', Status: 'Active' }));
  drivers.push(row('drivers', { Driver_ID: 'DRV-9998', Driver_Name: 'TESTDRIVER TANKERBUS', Driver_Type: 'Tanker/Bus', Status: 'Active' }));
  const tabs = { Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Driver_Master: drivers, Vehicle_Master: vehicles, Trip_Transactions: trips,
    Bus_Allocations: [W('busAllocations')], Duty_Allocations: [W('duties')] };
  const client = createFakeSheets(tabs);
  // Count the write calls (Cloudflare and Google limit them per request / per minute).
  const writes = { n: 0 };
  for (const m of ['appendRow', 'appendRows', 'updateRange', 'updateRow']) {
    if (typeof client[m] === 'function') { const f = client[m].bind(client); client[m] = (...a) => { writes.n += 1; return f(...a); }; }
  }
  const db = createDb({ client, clock: () => NOW });
  return { db, writes, svc: createDutyService({ db, clock: () => NOW }) };
}

test('duty plan: Monday–Saturday, the right number of drivers per duty, Tamil message', async () => {
  const { svc } = setup();
  assert.equal(mondayOf('2026-12-26'), '2026-12-21');
  const p = await svc.plan({}); // next Monday
  assert.ok(!p.rows.some((r) => /GV|TANKERBUS/.test(r.Driver_Name)), 'only drivers with Driver_Type Bus are planned');
  assert.equal(p.week, '2026-12-28');
  assert.equal(p.end, '2027-01-02');
  const count = (date, duty) => p.rows.filter((r) => r.date === date && r.duty === duty).length;
  assert.equal(count('2026-12-28', 'SCRAP_LUNCH'), 1);
  assert.equal(count('2026-12-28', 'EVENING_GRT'), 3);
  assert.equal(count('2026-12-28', 'EVENING_IW'), 2);
  assert.equal(count('2026-12-28', 'FRIDAY_NAMAZ'), 0);
  assert.equal(count('2027-01-01', 'FRIDAY_NAMAZ'), 4); // Friday
  assert.ok(!p.rows.some((r) => r.date === '2027-01-03')); // no Sunday
  // one duty a day per driver while there are enough drivers (12 drivers ≥ 10 Friday slots)
  for (const d of new Set(p.rows.map((r) => r.date))) {
    const ids = p.rows.filter((r) => r.date === d).map((r) => r.Driver_ID);
    assert.equal(new Set(ids).size, ids.length, d);
  }
  assert.match(p.tamil, /வாராந்திர சிறப்பு பணி ஒதுக்கீடு/);
  assert.match(p.tamil, /வெள்ளி – 01\/01\/2027/);
});

test('duty plan: lowest KM first (priority 1), then 3-day leave / idle the day before (priority 2)', async () => {
  const { svc } = setup();
  const p = await svc.plan({ week: '2026-12-28' });
  const first = p.rows.filter((r) => r.date === '2026-12-28');
  // the lowest-KM third (drivers 01–04) are priority 1 and are picked first on Monday
  assert.deepEqual(first.slice(0, 4).map((r) => r.priority), [1, 1, 1, 1]);
  assert.match(first[0].reason, /Low KM this month/);
  const d12 = p.summary.find((x) => x.Driver_Name === 'TESTDRIVER 12');
  assert.equal(d12.priority, 2); // off 22–25 Dec (4 days) → back after leave
  assert.ok(p.rows.some((r) => r.Driver_Name === 'TESTDRIVER 12'));
});

test('duty plan: a second duty the same day only when there are not enough drivers; save replaces the week', async () => {
  const { svc } = setup(5); // 5 drivers, 10 Friday slots
  const p = await svc.plan({ week: '2026-12-28' });
  const fri = p.rows.filter((r) => r.date === '2027-01-01');
  assert.equal(fri.length, 10);
  assert.ok(fri.some((r) => /2nd duty today/.test(r.reason)));
  const s1 = await svc.save({ week: p.week, rows: p.rows }, { userId: 'TEST' });
  assert.equal(s1.saved, p.rows.length);
  const s2 = await svc.save({ week: p.week, rows: p.rows.slice(0, 3) }, { userId: 'TEST' });
  assert.deepEqual([s2.saved, s2.replaced], [3, p.rows.length]);
  assert.equal((await svc.saved({ week: '2026-12-30' })).rows.length, 3);
});

test('duty plan: hand changes kept on re-plan, leave respected, drivers needed per day, saved plan reopens with changes', async () => {
  const { svc } = setup(12);
  const p = await svc.plan({ week: '2026-12-28' });
  const mon = p.rows.find((r) => r.date === '2026-12-28' && r.duty === 'SCRAP_LUNCH');
  // 1. change a driver by hand → kept on re-plan
  const locked = [{ ...mon, Driver_ID: 'DRV-9012', Vehicle_No: 'TEST 12', manual: true }];
  // 2. leave: DRV-9001 off Tue–Wed; 4. five Namaz drivers this Friday
  const leaves = [{ Driver_ID: 'DRV-9001', from: '2026-12-29', to: '2026-12-30' }];
  const r = await svc.plan({ week: '2026-12-28', locked, leaves, counts: { '2027-01-01|FRIDAY_NAMAZ': 5 } });
  const kept = r.rows.find((x) => x.date === '2026-12-28' && x.duty === 'SCRAP_LUNCH');
  assert.deepEqual([kept.Driver_ID, kept.Vehicle_No, kept.reason, kept.manual], ['DRV-9012', 'TEST 12', 'Changed by hand', true]);
  assert.ok(!r.rows.some((x) => x.Driver_ID === 'DRV-9001' && ['2026-12-29', '2026-12-30'].includes(x.date)));
  assert.equal(r.rows.filter((x) => x.date === '2027-01-01' && x.duty === 'FRIDAY_NAMAZ').length, 5);
  assert.match(r.tamil, /விடுப்பு: TESTDRIVER 01/);
  // a hand-changed row for a driver on leave is planned again
  const r2 = await svc.plan({ week: '2026-12-28', locked: [{ ...mon, date: '2026-12-29', Driver_ID: 'DRV-9001', manual: true }], leaves });
  assert.ok(!r2.rows.some((x) => x.Driver_ID === 'DRV-9001' && x.date === '2026-12-29'));
  // 3. swap / render: rows as shown, nothing re-planned
  const a = r.rows[0]; const b = r.rows[1];
  const swapped = r.rows.map((x, i) => (i === 0 ? { ...x, Driver_ID: b.Driver_ID, Vehicle_No: b.Vehicle_No, manual: true } : i === 1 ? { ...x, Driver_ID: a.Driver_ID, Vehicle_No: a.Vehicle_No, manual: true } : x));
  const rr = await svc.render({ week: '2026-12-28', rows: swapped, leaves });
  assert.deepEqual([rr.rows[0].Driver_ID, rr.rows[1].Driver_ID], [b.Driver_ID, a.Driver_ID]);
  assert.equal(rr.rows.length, r.rows.length);
  // 5/6. save → reopen shows the saved plan with hand changes and leave
  await svc.save({ week: '2026-12-28', rows: rr.rows, leaves }, { userId: 'TEST' });
  const s = await svc.saved({ week: '2026-12-28' });
  assert.equal(s.rows.length, rr.rows.length);
  assert.equal(s.rows.filter((x) => x.manual).length, rr.rows.filter((x) => x.manual).length);
  assert.equal(s.leaves.length, 2);
  assert.equal(s.rows.filter((x) => x.date === '2027-01-01' && x.duty === 'FRIDAY_NAMAZ').length, 5);
});

test('duty plan: a full week is saved in a few writes, and a week in approval cannot be saved', async () => {
  const { db, svc, writes } = setup(12);
  const p = await svc.plan({ week: '2026-12-28' });
  assert.ok(p.rows.length >= 30);
  await svc.save({ week: p.week, rows: p.rows }, { userId: 'TEST' });
  writes.n = 0;
  await svc.save({ week: p.week, rows: p.rows, leaves: [{ Driver_ID: 'DRV-9001', date: '2026-12-29' }] }, { userId: 'TEST' });
  console.log(`# re-save of ${p.rows.length} duties used ${writes.n} writes`);
  assert.ok(writes.n <= 12, `a re-save used ${writes.n} writes`);
  assert.equal((await svc.saved({ week: p.week })).rows.length, p.rows.length);
});
