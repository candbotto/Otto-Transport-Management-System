'use strict';

/**
 * Business logic check (audit Phase 3, 30 Dec 2026). Fake data only. Every expected figure below was worked out by
 * hand from the rows written here (the working is in the comments) – not by calling OTMS code – and is then compared
 * with what OTMS calculates. If a figure here ever differs, either the business rule changed (needs the owner's
 * approval) or a bug crept in.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { TABS, getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createReportsService } = require('../src/modules/reports/reports.service');
const { slabInfo, priceEntry, dailyPayable } = require('../src/modules/overtime/overtime.rules');

const W = (k) => [...getTab(k).columns, ...(['counters', 'auditLog'].includes(k) ? [] : SYSTEM_COLUMNS)];
function freshDb() {
  const tabs = {};
  for (const [k, t] of Object.entries(TABS)) if (t.store !== 'auth' && t.kind !== 'report') tabs[t.tab] = [W(k)];
  tabs.Counters = [getTab('counters').columns]; tabs.Audit_Log = [getTab('auditLog').columns];
  return createDb({ client: createFakeSheets(tabs), cacheTtlMs: 0 });
}
const ctx = { userId: 'TEST' };

async function seed() {
  const db = freshDb();
  const ins = (e, r) => db.repo(e).insert(r, ctx);
  const V1 = await ins('vehicles', { Vehicle_No: 'TEST 01 A 0001', Vehicle_Type: 'Bus', Capacity: 40, Status: 'Active', Tank_Capacity: 150 });
  const V2 = await ins('vehicles', { Vehicle_No: 'TEST 02 B 0002', Vehicle_Type: 'Bus', Capacity: 40, Status: 'Active' });
  const V3 = await ins('vehicles', { Vehicle_No: 'TEST 03 C 0003', Vehicle_Type: 'Car', Capacity: 4, Status: 'Active' }); // not counted in Reports
  const trip = (v, d, s, c, p) => ins('trips', { Trip_Date: d, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_Name: 'TEST DRIVER', Start_KM: s, Closing_KM: c, Total_KM: c - s, Trip_Type: 'Other', Employees_Travelled: p, Seating_Capacity: 40 });
  await trip(V1, '2026-11-01', 1000, 1040, 30); // 40 km
  await trip(V1, '2026-11-03', 1040, 1100, 25); // 60 km
  await trip(V1, '2026-11-30', 1100, 1130, 20); // 30 km – last day of the period, must count
  await trip(V1, '2026-12-01', 1130, 1150, 10); // outside the period
  await trip(V2, '2026-11-05', 500, 600, 40); // 100 km
  await trip(V3, '2026-11-05', 10, 20, 2); // car: not in Reports
  const fuel = (v, d, p, q, r) => ins('fuel', { Transaction_Date: d, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Product_Type: p, Quantity: q, Rate_Per_Unit: r, Total_Amount: q * r });
  await fuel(V1, '2026-11-02', 'DIESEL', 10, 90); // ₹900, 10 L
  await fuel(V1, '2026-11-20', 'ADBLUE', 5, 60); // ₹300 – a cost, but not fuel litres
  await fuel(V1, '2026-12-02', 'DIESEL', 10, 90); // outside
  await fuel(V2, '2026-11-10', 'DIESEL', 20, 95); // ₹1,900, 20 L
  await fuel(V2, '2026-11-11', 'DIESEL', 160, 1); // ₹160, 160 L – a fill bigger than…(V2 has no tank size: not flagged)
  await ins('maintenance', { Maintenance_Date: '2026-11-15', Vehicle_ID: V1.Vehicle_ID, Vehicle_No: V1.Vehicle_No, Work_Category: 'Service', Spare_Amount: 2000, Labour_Amount: 500, Other_Amount: 0, Total_Amount: 2500 });
  await ins('maintenance', { Maintenance_Date: '2026-10-31', Vehicle_ID: V2.Vehicle_ID, Vehicle_No: V2.Vehicle_No, Work_Category: 'Service', Total_Amount: 1000 }); // outside
  const tag = (v, t, s, a) => ins('fastag', { Transaction_Date: t, Vehicle_ID: v.Vehicle_ID, Vehicle_No_Snapshot: v.Vehicle_No, Plaza_Name: 'TEST PLAZA', Toll_Amount: a, Transaction_Status: s });
  await tag(V1, '2026-11-03T08:00:00', 'Toll', 150); // cost, trip that day
  await tag(V1, '2026-11-04T08:00:00', 'Toll', 50); // cost, NO trip on 4 Nov → "toll but no trip"
  await tag(V1, '2026-11-05T08:00:00', 'Tag fee', 25); // cost
  await tag(V1, '2026-11-06T08:00:00', 'Toll correction', -20); // cost (refund)
  await tag(V1, '2026-11-07T08:00:00', 'Recharge', -500); // money put on the tag – not a cost
  await tag(V1, '2026-11-08T08:00:00', 'Balance transfer', 300); // not a cost
  await ins('food', { Allowance_Date: '2026-11-03', Driver_Name: 'TEST DRIVER', Vehicle_ID: V1.Vehicle_ID, Vehicle_No: V1.Vehicle_No, Purpose_Of_Work: 'Night duty', Allowance_Amount: 100 });
  await ins('food', { Allowance_Date: '2026-11-05', Driver_Name: 'TEST DRIVER', Vehicle_ID: V2.Vehicle_ID, Vehicle_No: V2.Vehicle_No, Purpose_Of_Work: 'Night duty', Allowance_Amount: 50 });
  return { db, V1, V2, V3 };
}

test('Vehicle cost summary matches the hand-worked figures (KM, fuel, KM/L, FASTag, cost per KM)', async () => {
  const { db, V1, V2, V3 } = await seed();
  const rep = createReportsService({ db, services: {}, clock: () => new Date('2026-12-15T06:00:00Z') });
  const r = await rep.vehicleCosts({ from: '2026-11-01', to: '2026-11-30' });
  const row = (v) => r.rows.find((x) => x.Vehicle_ID === v.Vehicle_ID);
  assert.equal(row(V3), undefined, 'a car (not in Reports) is left out');

  // V1: trips 3; KM 40+60+30 = 130; passengers 30+25+20 = 75; fuel 900+300 = 1,200 (litres 10 – AdBlue is not fuel);
  // maintenance 2,500; FASTag 150+50+25−20 = 205 (recharge and transfer are not costs); food 100.
  // Total 1,200+2,500+205+100 = 4,005. Cost/KM 4,005÷130 = 30.807… → 30.81. Cost/employee 4,005÷75 = 53.40.
  // KM/L 130÷10 = 13. Toll days 3 and 4 Nov, trip only on 3 Nov → 1 toll day without a trip.
  assert.deepEqual(
    (({ trips, km, passengers, fuel, fuelLitres, maintenance, fastag, food, total, costPerKm, costPerEmployee, kmPerLitre, tollNoTrip, overFill }) => ({ trips, km, passengers, fuel, fuelLitres, maintenance, fastag, food, total, costPerKm, costPerEmployee, kmPerLitre, tollNoTrip, overFill }))(row(V1)),
    { trips: 3, km: 130, passengers: 75, fuel: 1200, fuelLitres: 10, maintenance: 2500, fastag: 205, food: 100, total: 4005, costPerKm: 30.81, costPerEmployee: 53.4, kmPerLitre: 13, tollNoTrip: 1, overFill: 0 },
  );
  // V2: trips 1; KM 100; passengers 40; fuel 1,900+160 = 2,060, litres 180; maintenance 0 (31 Oct is outside);
  // food 50. Total 2,110. Cost/KM 21.10. KM/L 100÷180 = 0.555… → 0.56.
  assert.deepEqual(
    (({ trips, km, fuel, fuelLitres, maintenance, food, total, costPerKm, kmPerLitre }) => ({ trips, km, fuel, fuelLitres, maintenance, food, total, costPerKm, kmPerLitre }))(row(V2)),
    { trips: 1, km: 100, fuel: 2060, fuelLitres: 180, maintenance: 0, food: 50, total: 2110, costPerKm: 21.1, kmPerLitre: 0.56 },
  );
  // Fleet: KM 230; total 6,115; cost/KM 6,115÷230 = 26.586… → 26.59; KM/L 230÷190 = 1.2105… → 1.21.
  // Average Bus KM/L 1.21; 70% of it is 0.85 → V2 (0.56) is "low mileage", V1 (13) is not.
  assert.equal(r.totals.km, 230); assert.equal(r.totals.total, 6115); assert.equal(r.totals.costPerKm, 26.59); assert.equal(r.totals.kmPerLitre, 1.21);
  assert.equal(row(V2).lowMileage, true); assert.equal(row(V1).lowMileage, false);
});

test('Date filter: both ends of the period are included, nothing outside is counted, nothing twice', async () => {
  const { db, V1 } = await seed();
  const rep = createReportsService({ db, services: {}, clock: () => new Date('2026-12-15T06:00:00Z') });
  const one = async (from, to) => (await rep.vehicleCosts({ from, to })).rows.find((x) => x.Vehicle_ID === V1.Vehicle_ID) || { km: 0, trips: 0 };
  assert.equal((await one('2026-11-30', '2026-11-30')).km, 30, 'a one-day period gives that day');
  assert.equal((await one('2026-12-01', '2026-12-31')).km, 20, 'December only: the 1 Dec trip');
  // November + December separately add up to the two months together (no row counted twice or lost).
  const both = await one('2026-11-01', '2026-12-31');
  assert.equal(both.km, (await one('2026-11-01', '2026-11-30')).km + (await one('2026-12-01', '2026-12-31')).km);
  assert.equal(both.km, 150);
});

test('Overtime: amount from the slab, bands, start time, "beyond 8 loads", and the daily cap', () => {
  const slab = (o) => slabInfo({ Slab_ID: o.id, Status: 'Active', Effective_From: '2024-01-01', ...o });
  const upTo50 = slab({ id: 'S1', OT_Category: 'Trip Up to 50 KM', Rate_Type: 'Per Trip', OT_Rate: '₹ 75.00', Remarks: 'Max OT cap' });
  const above50 = slab({ id: 'S2', OT_Category: 'Trip Above 50 KM', Rate_Type: 'Per Trip', OT_Rate: '₹ 150.00', Remarks: 'Max OT cap' });
  const night = slab({ id: 'S3', OT_Category: 'Night duty', Rate_Type: 'Per Night Trip', OT_Rate: '200', From_Hours: '19:30' });
  const loads = slab({ id: 'S4', OT_Category: 'Loads Beyond 8 per Day', Rate_Type: 'Per Trip', OT_Rate: '40', Remarks: 'Max OT cap' });
  // 2 trips × ₹75 = ₹150
  assert.equal(priceEntry(upTo50, { date: '2026-11-10', km: 40, quantity: 2 }).amount, 150);
  // 60 km cannot use the "up to 50" rule; the "above 50" rule pays 1 × ₹150
  assert.ok(priceEntry(upTo50, { date: '2026-11-10', km: 60, quantity: 1 }).errors.Trip_KM);
  assert.equal(priceEntry(above50, { date: '2026-11-10', km: 60, quantity: 1 }).amount, 150);
  // night rule: start 19:00 is too early; 22:00 pays ₹200
  assert.ok(priceEntry(night, { date: '2026-11-10', start: '19:00', quantity: 1 }).errors.Start_Time);
  assert.equal(priceEntry(night, { date: '2026-11-10', start: '22:00', quantity: 1 }).amount, 200);
  // 11 loads in the day, paid only beyond 8 → 3 × ₹40 = ₹120; 8 loads → no OT
  assert.equal(priceEntry(loads, { date: '2026-11-10', quantity: 11 }).amount, 120);
  assert.ok(priceEntry(loads, { date: '2026-11-10', quantity: 8 }).errors.Quantity);
  // Daily cap ₹400: capped rules 150+150+120 = 420 → 400; the night rule (200, not capped) is added in full → 600.
  // With a day salary of ₹500 typed that day the cap is ₹500 → 420 stays + 200 = 620.
  const slabs = new Map([['S1', upTo50], ['S2', above50], ['S3', night], ['S4', loads]]);
  const day = (salary) => [['S1', 150], ['S2', 150], ['S4', 120], ['S3', 200]].map(([id, amt]) => ({ Driver_ID: 'DRV-T', OT_Date: '2026-11-10', Applied_Slab_ID: id, Calculated_OT_Amount: amt, Day_Salary: salary }));
  const [a] = dailyPayable(day(0), slabs, 400);
  assert.deepEqual({ gross: a.gross, capCut: a.capCut, payable: a.payable }, { gross: 620, capCut: 20, payable: 600 });
  const [b] = dailyPayable(day(500), slabs, 400);
  assert.deepEqual({ cap: b.cap, payable: b.payable }, { cap: 500, payable: 620 });
});

test('Large data: a year of trips for 90 buses (≈ 66,000 rows) gives exact totals, quickly', async () => {
  // Audit Phase 5 (30 Dec 2026). 90 buses × 365 days × 2 trips of 37 km with 30 passengers.
  // Hand-worked: trips 65,700; KM 65,700 × 37 = 24,30,900; passengers 65,700 × 30 = 19,71,000.
  const vehicles = Array.from({ length: 90 }, (_, i) => ({ Vehicle_ID: `VEH-${String(i + 1).padStart(4, '0')}`, Vehicle_No: `TEST ${i}`, Vehicle_Type: 'Bus', Status: 'Active' }));
  const trips = [];
  for (const v of vehicles) for (let d = 0; d < 365; d += 1) for (let k = 0; k < 2; k += 1) {
    const day = new Date(Date.UTC(2026, 0, 1) + d * 86400000).toISOString().slice(0, 10);
    trips.push({ Vehicle_ID: v.Vehicle_ID, Trip_Date: day, Start_KM: 1000, Closing_KM: 1037, Total_KM: 37, Employees_Travelled: 30 });
  }
  const data = { vehicles, trips, fuel: [], maintenance: [], fastag: [], food: [] };
  const db = { repo: (e) => ({ findAll: async () => data[e] }) };
  const rep = createReportsService({ db, services: {}, clock: () => new Date('2027-01-10T06:00:00Z') });
  const t0 = Date.now();
  const r = await rep.vehicleCosts({ from: '2026-01-01', to: '2026-12-31' });
  const ms = Date.now() - t0;
  assert.deepEqual({ trips: r.totals.trips, km: r.totals.km, passengers: r.totals.passengers, vehicles: r.totals.vehicles }, { trips: 65700, km: 2430900, passengers: 1971000, vehicles: 90 });
  assert.ok(ms < 3000, `took ${ms} ms`);
});
