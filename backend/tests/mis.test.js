'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/modules/reports/mis.formulas');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createMisService } = require('../src/modules/reports/mis.service');

// ------------------------------------------------------------------ formulas (pure)

test('mis formulas: ratios give N/A (null) on a zero or missing denominator', () => {
  assert.equal(F.ratio(100, 0), null);
  assert.equal(F.ratio(100, ''), null);
  assert.equal(F.ratio(100, null), null);
  assert.equal(F.ratio('', 10), null);
  assert.equal(F.ratio(100, 50), 2);
  assert.equal(F.ratio('1,000', '₹ 50'), 20);
  assert.equal(F.percent(25, 0), null);
  assert.equal(F.percent(25, 100), 25);
  assert.equal(F.change(110, 100), 10); // budget variance / change from last month
  assert.equal(F.change(90, 0), null);
});

test('mis formulas: part months are counted by days (yearly costs spread evenly)', () => {
  assert.equal(F.monthsCovered('2026-04-01', '2026-04-30'), 1);
  assert.equal(F.monthsCovered('2026-04-01', '2026-04-15'), 0.5);
  assert.equal(Math.round(F.monthsCovered('2026-04-01', '2027-03-31') * 1000) / 1000, 12);
  assert.equal(F.monthsCovered('2026-05-10', '2026-05-01'), 0);
  assert.equal(F.daysBetween('2026-02-01', '2026-02-28'), 28);
  // EMI 10,000 + (insurance 24,000 + road tax 6,000 + permit 6,000) ÷ 12 = 13,000 a month
  assert.equal(F.vehicleMonthlyFixed({ EMI_Lease_Monthly: 10000, Insurance_Annual_Cost: 24000, Road_Tax_Annual_Cost: 6000, Permit_Annual_Cost: 6000 }), 13000);
  assert.equal(F.vehicleMonthlyFixed({}), 0); // nothing filled yet
  assert.equal(F.driverMonthly({ Monthly_Salary: 18000, Monthly_Benefits: '2,000' }), 20000);
  assert.equal(F.driverMonthly({ Monthly_Salary: '' }), 0);
});

test('mis formulas: full-to-full KM per litre', () => {
  // full at 1,000 → 40 L (not full) at 1,200 → 30 L full at 1,500: 500 KM ÷ 70 L
  const r = F.fullTankKmpl([
    { date: '2026-12-01', km: 1000, litres: 60, full: true },
    { date: '2026-12-05', km: 1200, litres: 40, full: false },
    { date: '2026-12-09', km: 1500, litres: 30, full: true },
  ]);
  assert.deepEqual([r.km, r.litres, r.windows], [500, 70, 1]);
  assert.equal(Math.round(r.kmpl * 100) / 100, 7.14);
  // one full fill only, or no full fills → N/A
  assert.equal(F.fullTankKmpl([{ date: '2026-12-01', km: 1000, litres: 60, full: true }]).kmpl, null);
  assert.equal(F.fullTankKmpl([{ date: '2026-12-01', km: 1000, litres: 60, full: false }]).kmpl, null);
  assert.equal(F.fullTankKmpl([]).kmpl, null);
  // a backwards odometer does not make a window
  assert.equal(F.fullTankKmpl([{ date: '2026-12-01', km: 1500, litres: 60, full: true }, { date: '2026-12-02', km: 1400, litres: 20, full: true }]).kmpl, null);
});

test('mis formulas: expected litres, excess fuel, repair days and availability', () => {
  assert.equal(F.expectedLitres(500, 5), 100);
  assert.equal(F.expectedLitres(500, 0), null);
  assert.equal(F.expectedLitres(0, 5), 0); // zero KM → nothing expected
  assert.equal(F.excessFuelCost(120, 100, 90), 1800);
  assert.equal(F.excessFuelCost(90, 100, 90), -900); // used less than expected = saving
  assert.equal(F.excessFuelCost(90, null, 90), null);
  // 3 Dec–5 Dec and 5 Dec–6 Dec overlap → 4 days; an in date without out = 1 day; outside the period ignored
  assert.equal(F.repairDays([{ in: '2026-12-03', out: '2026-12-05' }, { in: '2026-12-05', out: '2026-12-06' }], '2026-12-01', '2026-12-31'), 4);
  assert.equal(F.repairDays([{ in: '2026-12-10', out: '' }], '2026-12-01', '2026-12-31'), 1);
  assert.equal(F.repairDays([{ in: '2026-11-28', out: '2026-12-02' }], '2026-12-01', '2026-12-31'), 2);
  assert.equal(F.repairDays([{ in: '', out: '' }], '2026-12-01', '2026-12-31'), 0);
  assert.equal(F.availability(31, 4), (27 / 31) * 100);
  assert.equal(F.availability(0, 0), null);
});

// ------------------------------------------------------------------ service on a fake sheet (clearly fake data)

const NOW = new Date('2026-12-22T05:00:00Z');
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup({ empty = false } = {}) {
  const v = (id, no, extra = {}) => row('vehicles', { Vehicle_ID: id, Vehicle_No: no, Vehicle_Type: 'Bus', Status: 'Active', ...extra });
  const trip = (id, d, veh, s, c, extra = {}) => row('trips', { Trip_ID: id, Trip_Date: d, Vehicle_ID: veh, Start_KM: s, Closing_KM: c, Total_KM: c - s, ...extra });
  const tabs = {
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'),
      v('VEH-9001', 'TEST 0001', { Benchmark_KMPL: 5, Monthly_Target_KM: 1000, EMI_Lease_Monthly: 31000, Insurance_Annual_Cost: 12000, Tank_Capacity: 100, Ownership: 'Own', FC_Expiry: '2026-12-25' }),
      v('VEH-9002', 'TEST 0002', { Ownership: 'Hired' }),
      v('VEH-9003', 'TEST 0003', { Status: 'Inactive' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Status: 'Active', Monthly_Salary: 15500, Monthly_Benefits: 0 })],
    Route_Master: [W('routes')],
    Trip_Transactions: [W('trips')], Fuel_Transactions: [W('fuel')], Maintenance_Transactions: [W('maintenance')],
    FASTag_Transactions: [W('fastag')], Food_Allowance: [W('food')], OT_Transactions: [W('overtime')], OT_Slab_Master: [W('otSlabs')],
  };
  if (!empty) {
    tabs.Trip_Transactions.push(
      trip('TRP-1', '2026-12-01', 'VEH-9001', 1000, 1300, { Employees_Travelled: 30, Empty_KM: 30 }),
      trip('TRP-2', '2026-12-02', 'VEH-9001', 1300, 1500, { Employees_Travelled: 20, Empty_KM: 20 }),
      trip('TRP-3', '2026-12-02', 'VEH-9002', 5000, 5400, { Employees_Travelled: 50 }),
      trip('TRP-4', '2026-11-10', 'VEH-9001', 500, 1000),
    );
    tabs.Fuel_Transactions.push(
      row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-11-30', Vehicle_ID: 'VEH-9001', Product_Type: 'DIESEL', Quantity: 50, Total_Amount: 4500, Odometer_KM: 1000, Full_Tank: 'Yes' }),
      row('fuel', { Fuel_ID: 'FUL-2', Transaction_Date: '2026-12-02', Vehicle_ID: 'VEH-9001', Product_Type: 'DIESEL', Quantity: 125, Total_Amount: 11250, Odometer_KM: 1500, Full_Tank: 'Yes' }),
      row('fuel', { Fuel_ID: 'FUL-3', Transaction_Date: '2026-12-02', Vehicle_ID: 'VEH-9001', Product_Type: 'ADBLUE', Quantity: 10, Total_Amount: 750 }),
      row('fuel', { Fuel_ID: 'FUL-4', Transaction_Date: '2026-12-02', Vehicle_ID: 'VEH-9002', Product_Type: 'DIESEL', Quantity: 80, Total_Amount: 7200 }),
    );
    tabs.Maintenance_Transactions.push(
      row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-12-05', Vehicle_ID: 'VEH-9001', Total_Amount: 2000, Work_Category: 'Brakes', Service_Type: 'Breakdown', Workshop_In: '2026-12-05', Workshop_Out: '2026-12-06' }),
      row('maintenance', { Maintenance_ID: 'MNT-2', Maintenance_Date: '2026-12-15', Vehicle_ID: 'VEH-9001', Total_Amount: 1000, Work_Category: 'Brakes' }),
    );
    tabs.FASTag_Transactions.push(row('fastag', { FASTag_Transaction_ID: 'FTG-1', Transaction_Date: '2026-12-01T08:00:00', Vehicle_ID: 'VEH-9001', Toll_Amount: 250, Transaction_Status: 'Toll' }));
    tabs.Food_Allowance.push(
      row('food', { Food_ID: 'FOD-1', Allowance_Date: '2026-12-01', Vehicle_ID: 'VEH-9001', Allowance_Amount: 200 }),
      row('food', { Food_ID: 'FOD-2', Allowance_Date: '2026-12-01', Allowance_Amount: 100 }), // not linked to a vehicle
    );
  }
  const db = createDb({ client: createFakeSheets(tabs), clock: () => NOW });
  return createMisService({ db, clock: () => NOW });
}

test('mis: Fleet MIS for a month – costs, per KM, KMPL, utilization, never double-counted', async () => {
  const mis = setup();
  const r = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  const k = Object.fromEntries(Object.entries(r.kpis).map(([n, x]) => [n, x.value]));
  // Operating: fuel 11250 + 750 + 7200, maintenance 3000, tolls 250, food 300 (100 not linked) = 22,750
  assert.equal(k.operatingCost, 22750);
  // Fixed: VEH-9001 31,000 + 12,000 ÷ 12 = 32,000; driver 15,500 → 47,500 (inactive VEH-9003 has none)
  assert.equal(k.fixedCost, 47500);
  assert.equal(k.overallCost, 70250);
  assert.equal(k.totalKm, 900); // 300 + 200 + 400
  assert.equal(k.overallCostPerKm, 78.06); // 70,250 ÷ 900 = sum ÷ sum
  assert.equal(k.operatingCostPerKm, 25.28);
  // Employee cost = salary 15,500 + food 300 (no overtime) – a view of the overall cost, not added again
  assert.equal(k.employeeCost, 15800);
  assert.equal(k.employeeCostPerKm, 17.56);
  assert.equal(k.kmpl, 4.39); // 900 KM ÷ 205 L (diesel only, AdBlue excluded)
  assert.equal(k.deadKmPct, 10); // 50 empty of 500 KM on trips that have empty KM
  assert.equal(k.downtimeDays, 2);
  assert.equal(k.costPerEmployeeCarried, 702.5); // 70,250 ÷ 100

  const a = r.vehicles.find((v) => v.Vehicle_ID === 'VEH-9001');
  assert.equal(a.km, 500);
  assert.equal(a.fullTankKmpl, 4); // 500 KM between full fills ÷ 125 L
  assert.equal(a.expectedLitres, 100); // 500 ÷ benchmark 5
  assert.equal(a.excessLitres, 25);
  assert.equal(a.excessCost, 2250); // 25 L × ₹90
  assert.equal(a.kmUtilization, 50); // 500 of 1,000 target
  assert.equal(a.dayUtilization, 6.9); // 2 run days of 29 available (31 − 2 in the workshop)
  assert.equal(a.availability, 93.55);
  assert.equal(a.overFill, 1); // 125 L in a 100 L tank
  const b = r.vehicles.find((v) => v.Vehicle_ID === 'VEH-9002');
  assert.equal(b.excessCost, null); // no benchmark → N/A
  assert.equal(b.kmUtilization, null); // no target → N/A
  assert.equal(b.fixed, 0);
  // previous period = November (one trip, 500 KM; full fill only)
  assert.equal(r.previous.from, '2026-11-01');
  assert.equal(r.kpis.totalKm.previous, 500);
  assert.equal(r.kpis.totalKm.change, 80);
  assert.ok(r.trend.some((m) => m.month === '2026-11') && r.trend.some((m) => m.month === '2026-12'));
  assert.deepEqual(r.ownership.map((o) => o.ownership).sort(), ['Hired', 'Own']);
  assert.equal(r.top10[0].Vehicle_ID, 'VEH-9001');
  assert.ok(r.inputs.find((i) => i.field.startsWith('Benchmark')).filled === 1);
});

test('mis: with no data every ratio is N/A and nothing breaks', async () => {
  const mis = setup({ empty: true });
  const r = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(r.kpis.totalKm.value, 0);
  for (const k of ['overallCostPerKm', 'operatingCostPerKm', 'employeeCostPerKm', 'kmpl', 'costPerTrip', 'costPerEmployeeCarried', 'deadKmPct', 'availability']) {
    assert.equal(r.kpis[k].value, null, k);
  }
  assert.equal(r.kpis.fixedCost.value, 47500); // fixed costs run even when nothing moves
  const al = await mis.alerts({ from: '2026-12-01', to: '2026-12-31' });
  assert.ok(Array.isArray(al.alerts));
});

test('mis: alerts with problem, rupee impact and action', async () => {
  const mis = setup();
  const r = await mis.alerts({ from: '2026-12-01', to: '2026-12-31' });
  const types = r.alerts.map((a) => a.type);
  assert.ok(types.includes('Low mileage')); // 4 KM/L vs benchmark 5 (−20%)
  assert.ok(types.includes('Over-fill'));
  assert.ok(types.includes('Repeat repair')); // brakes on 5 Dec and 15 Dec
  assert.ok(types.includes('Document expiry')); // FC on 25 Dec, 3 days away
  assert.ok(types.includes('Idle vehicle')); // last trips on 2 Dec, today 22 Dec
  const low = r.alerts.find((a) => a.type === 'Low mileage' && a.vehicle === 'TEST 0001');
  assert.equal(low.impact, 2250);
  assert.match(low.problem, /below its benchmark/);
  assert.ok(low.action.length > 10);
  // thresholds can be changed: idle limit 30 days → no idle alert
  const r2 = await mis.alerts({ from: '2026-12-01', to: '2026-12-31', idleDays: 30 });
  assert.ok(!r2.alerts.some((a) => a.type === 'Idle vehicle'));
  assert.equal(r2.limits.idleDays, 30);
});
