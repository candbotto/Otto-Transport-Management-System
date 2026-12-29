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

function setup({ empty = false, salary = null, carDriver = false, allBuses = false } = {}) {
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
  if (allBuses) tabs.Maintenance_Transactions.push(row('maintenance', { Maintenance_ID: 'MNT-AB', Maintenance_Date: '2026-12-31', Vehicle_No: 'ALL BUSES', Total_Amount: 900, Work_Category: 'Tyres' }));
  if (carDriver) tabs.Driver_Master.push(row('drivers', { Driver_ID: 'DRV-9060', Driver_Name: 'TESTDRIVER CAR', Driver_Type: 'Car', Status: 'Active' })); // not counted: car only
  if (salary) tabs.Driver_Salary = [W('driverSalary'), ...salary.map((x, i) => row('driverSalary', { Salary_ID: `SAL-${i + 1}`, ...x }))];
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

// ------------------------------------------------------------------ registers (other expenses, tyres, accidents, budgets…)

test('mis formulas: spreading a yearly bill and tyre cost per KM', () => {
  // ₹12,000 insurance paid in April, spread over 12 months → ₹1,000 a month
  assert.equal(F.spreadAmount(12000, '2026-04-10', 12, '2026-05-01', '2026-05-31'), 1000);
  assert.equal(Math.round(F.spreadAmount(12000, '2026-04-10', 12, '2026-04-01', '2027-03-31')), 12000);
  assert.equal(F.spreadAmount(12000, '2026-04-10', 12, '2027-04-01', '2027-04-30'), 0); // after the 12 months
  assert.equal(F.spreadAmount(500, '2026-05-03', 1, '2026-05-01', '2026-05-31'), 500); // one-off
  assert.equal(F.spreadAmount(500, '2026-05-03', 1, '2026-06-01', '2026-06-30'), 0);
  assert.equal(F.spreadAmount('', '2026-05-03', 12, '2026-05-01', '2026-05-31'), 0);
  // tyre ₹20,000 + retread ₹5,000 over 50,000 KM = ₹0.50 per KM; still on the vehicle → its latest KM
  assert.equal(F.tyreCostPerKm({ Fitted_KM: 10000, Removed_KM: 60000, Tyre_Cost: 20000, Retread_Cost: 5000 }).costPerKm, 0.5);
  assert.equal(F.tyreCostPerKm({ Fitted_KM: 10000, Tyre_Cost: 20000 }, 30000).costPerKm, 1);
  assert.equal(F.tyreCostPerKm({ Fitted_KM: 10000, Tyre_Cost: 20000 }, null).costPerKm, null); // no KM yet → N/A
  assert.equal(F.tyreCostPerKm({ Tyre_Cost: 20000 }, 30000).costPerKm, null);
});

function setupRegisters() {
  const v = (id, no, extra = {}) => row('vehicles', { Vehicle_ID: id, Vehicle_No: no, Vehicle_Type: 'Bus', Status: 'Active', ...extra });
  const trip = (id, d, veh, s, c, extra = {}) => row('trips', { Trip_ID: id, Trip_Date: d, Vehicle_ID: veh, Start_KM: s, Closing_KM: c, Total_KM: c - s, ...extra });
  const tabs = {
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'),
      v('VEH-9001', 'TEST 0001', { Branch: 'North', Service_Interval_KM: 1000 }),
      v('VEH-9002', 'TEST 0002', { Branch: 'South', Service_Interval_Days: 30 })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Status: 'Active' })],
    Route_Master: [W('routes')],
    Trip_Transactions: [W('trips'),
      trip('TRP-1', '2026-12-01', 'VEH-9001', 1000, 1400, { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Arrival_Status: 'On time' }),
      trip('TRP-2', '2026-12-03', 'VEH-9001', 1600, 2000, { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Arrival_Status: 'Late' }), // 200 KM gap
      trip('TRP-3', '2026-12-02', 'VEH-9002', 5000, 5200)],
    Fuel_Transactions: [W('fuel')], FASTag_Transactions: [W('fastag')], Food_Allowance: [W('food')], OT_Transactions: [W('overtime')], OT_Slab_Master: [W('otSlabs')],
    Maintenance_Transactions: [W('maintenance'),
      row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-11-01', Vehicle_ID: 'VEH-9001', Total_Amount: 100, Service_Type: 'Preventive', Odometer_KM: 1050 }),
      row('maintenance', { Maintenance_ID: 'MNT-2', Maintenance_Date: '2026-11-15', Vehicle_ID: 'VEH-9002', Total_Amount: 100, Service_Type: 'Preventive' })],
    Other_Expenses: [W('otherExpenses'),
      row('otherExpenses', { Expense_ID: 'OEX-1', Expense_Date: '2026-12-05', Vehicle_ID: 'VEH-9001', Category: 'Insurance', Cost_Type: 'Fixed', Amount: 12000, Spread_Months: 12 }),
      row('otherExpenses', { Expense_ID: 'OEX-2', Expense_Date: '2026-12-06', Vehicle_ID: 'VEH-9002', Category: 'Parking', Cost_Type: 'Variable', Amount: 300 }),
      row('otherExpenses', { Expense_ID: 'OEX-3', Expense_Date: '2026-12-07', Category: 'Driver allowance', Cost_Type: 'Variable', Amount: 200 })],
    Tyre_Register: [W('tyres'), row('tyres', { Tyre_ID: 'TYR-1', Serial_No: 'TESTSN1', Brand: 'TESTBRAND', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001', Fitted_Date: '2026-12-02', Fitted_KM: 1000, Tyre_Cost: 2000, Status: 'In use' })],
    Accident_Register: [W('accidents'), row('accidents', { Accident_ID: 'ACC-1', Accident_Date: '2026-12-04', Vehicle_ID: 'VEH-9002', Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Repair_Cost: 5000, Claim_Status: 'Settled', Claim_Amount: 3000, Description: 'Test' })],
    Budget_Master: [W('budgets'),
      row('budgets', { Budget_ID: 'BUD-1', Month: '2026-12', Branch: 'North', Category: 'Tyres', Budget_Amount: 1000 }),
      row('budgets', { Budget_ID: 'BUD-2', Month: '2026-12', Branch: 'South', Category: 'Accidents', Budget_Amount: 5000 })],
    App_Settings: [W('settings'), row('settings', { Setting_ID: 'SET-1', Setting_Key: 'odometerGapKm', Setting_Value: 150 })],
    Cleaning_Transactions: [W('cleaning'), row('cleaning', { Cleaning_ID: 'CLN-1', Cleaning_Date: '2026-12-01', Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Cleaning_Status: 'OK', Alcohol_Check: 'OK', Uniform_Check: 'OK' })],
    Cleaning_Working_Days: [W('cleaningMonths')], Month_Locks: [W('monthLocks')],
  };
  const db = createDb({ client: createFakeSheets(tabs), clock: () => NOW });
  return { db, mis: createMisService({ db, clock: () => NOW }) };
}

test('mis: other expenses (spread), tyres and accidents in the costs; budgets; filters', async () => {
  const { mis } = setupRegisters();
  const r = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  const cat = Object.fromEntries(r.categories.map((c) => [c.name, c.amount]));
  assert.equal(cat['Insurance, tax, permit'], 1000); // ₹12,000 over 12 months
  assert.equal(cat['Other variable'], 500); // parking 300 + allowance 200 (not linked to a vehicle)
  assert.equal(cat.Tyres, 2000);
  assert.equal(cat.Accidents, 2000); // repair 5,000 − settled claim 3,000
  assert.equal(r.kpis.overallCost.value, 5500);
  assert.equal(r.kpis.employeeCost.value, 200); // driver allowance counts as employee cost
  // budget vs actual (all branches): tyres 2,000 vs 1,000 → +100 %
  const tyres = r.budget.find((b) => b.category === 'Tyres');
  assert.deepEqual([tyres.budget, tyres.actual, tyres.variancePct], [1000, 2000, 100]);
  assert.equal(r.targets.overallCost, 6000);
  // branch filter: only North vehicles; costs not linked to a vehicle left out
  const n = await mis.summary({ from: '2026-12-01', to: '2026-12-31', branch: 'North' });
  assert.equal(n.filtered, true);
  assert.equal(n.kpis.overallCost.value, 3000); // insurance 1,000 + tyre 2,000
  assert.equal(n.budget.find((b) => b.category === 'Tyres').budget, 1000);
  assert.ok(!n.budget.some((b) => b.category === 'Accidents' && b.budget));
  assert.deepEqual(r.options.branches, ['North', 'South']);
  // daily fleet status
  const d2 = r.daily.find((d) => d.date === '2026-12-02');
  assert.deepEqual([d2.running, d2.idle], [1, 1]);
  // drill-down
  const e = await mis.vehicleEntries({ vehicle: 'VEH-9001', from: '2026-12-01', to: '2026-12-31' });
  assert.equal(e.trips.length, 2);
  assert.equal(e.other[0].inPeriod, 1000);
  assert.equal(e.tyres.length, 1);
});

test('mis: driver scorecard, tyres, compliance and the new alerts', async () => {
  const { mis } = setupRegisters();
  const d = await mis.drivers({ from: '2026-12-01', to: '2026-12-31' });
  const one = d.rows.find((x) => x.Driver_ID === 'DRV-9001');
  assert.deepEqual([one.daysDriven, one.trips, one.onTimePct, one.cleanPct, one.accidents], [2, 2, 50, 100, 1]);
  assert.equal(d.rosteredDays, 27); // December 2026 without Sundays
  assert.ok(one.score > 0 && one.score < 100);
  const t = await mis.tyres();
  assert.equal(t.rows[0].km, 1000); // fitted at 1,000, vehicle now at 2,000
  assert.equal(t.rows[0].costPerKm, 2);
  const c = await mis.compliance({});
  assert.equal(c.counts.missing, 11); // 2 vehicles × 5 documents + 1 licence, none filled
  const a = await mis.alerts({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(a.limits.odometerGapKm, 150); // from App_Settings
  assert.ok(a.alerts.some((x) => x.type === 'Odometer gap' && x.vehicle === 'TEST 0001'));
  // VEH-9001: last preventive at 1,050 KM, now 2,000, every 1,000 KM → 50 KM left; VEH-9002: 30 days from 15 Nov → overdue
  assert.ok(a.alerts.some((x) => x.type === 'Service due' && x.vehicle === 'TEST 0001'));
  assert.ok(a.alerts.some((x) => x.type === 'Service due' && x.vehicle === 'TEST 0002' && x.severity === 'high'));
  assert.ok(a.alerts.some((x) => x.type === 'Over budget')); // tyres North
});

test('month lock: no add, edit or delete in a locked month', async () => {
  const { db } = setupRegisters();
  const ctx = { userId: 'TEST' };
  const repo = db.repo('otherExpenses');
  const before = await repo.insert({ Expense_Date: '2026-11-20', Category: 'Parking', Amount: 50 }, ctx);
  const lock = await db.repo('monthLocks').insert({ Month: '2026-11', Status: 'Locked' }, ctx);
  await assert.rejects(repo.insert({ Expense_Date: '2026-11-21', Category: 'Parking', Amount: 50 }, ctx), /November 2026 is locked/);
  await assert.rejects(repo.update(before.Expense_ID, { Amount: 60 }, { ...ctx, expectedVersion: 1 }), /locked/);
  await assert.rejects(repo.update(before.Expense_ID, { Expense_Date: '2026-12-01' }, { ...ctx, expectedVersion: 1 }), /locked/); // moving out also refused
  await assert.rejects(repo.softDelete(before.Expense_ID, { ...ctx, expectedVersion: 1 }), /locked/);
  const ok = await repo.insert({ Expense_Date: '2026-12-02', Category: 'Parking', Amount: 50 }, ctx); // December is open
  assert.ok(ok.Expense_ID);
  // reopened
  await db.repo('monthLocks').update(lock.Lock_ID, { Status: 'Open' }, { ...ctx, expectedVersion: 1 });
  assert.ok((await repo.insert({ Expense_Date: '2026-11-22', Category: 'Parking', Amount: 50 }, ctx)).Expense_ID);
});

test('mis pack: month, 3-month comparison, quarter, gaps, leakages and recommendations', async () => {
  const mis = setup();
  const p = await mis.pack({ month: '2026-12' });
  assert.equal(p.month, '2026-12');
  assert.deepEqual(p.months.map((m) => m.month), ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(p.months[5].km, 900);
  assert.equal(p.quarter.current.name, 'Q3 FY 2026-27'); // Oct–Dec
  assert.equal(p.quarter.previous.name, 'Q2 FY 2026-27');
  assert.ok(p.gaps.some((g) => /\*\*/.test(g.gap)));
  assert.ok(p.leaks.some((l) => l.leak.startsWith('Excess fuel') && l.amount > 0));
  assert.ok(p.recommendations.some((r) => r.area === 'Fuel control'));
  assert.ok(p.recommendations.some((r) => /Month lock/.test(r.action)));
  // every case carries a date, a vehicle and the driver who operated it, so it can be checked in the sheet
  assert.ok(p.cases.length > 0);
  const fill = p.cases.find((c) => c.finding.startsWith('Low mileage'));
  assert.ok(fill && /^\d{4}-\d{2}-\d{2}$/.test(fill.date) && fill.vehicle && fill.driver && fill.entry);
});

test('mis formulas: KM per litre from the odometer on fuel bills', () => {
  const f = (d, km, litres) => ({ d, km, litres });
  const list = [f('2026-11-28', 1000, 90), f('2026-12-03', 1500, 100), f('2026-12-03', 1500, 20), f('2026-12-08', null, 40), f('2026-12-10', 2100, 80)];
  // 500 KM on 120 L (two bills at one fill) + 600 KM on 120 L (one bill without an odometer)
  assert.deepEqual(F.odometerKmpl(list, '2026-12-01', '2026-12-31'), { km: 1100, litres: 240, windows: 2, kmpl: 1100 / 240 });
  // a wrong odometer entry is skipped with its litres, and so is the jump back
  const wrong = [f('2026-12-01', 1000, 50), f('2026-12-02', 1250, 50), f('2026-12-03', 15000, 50), f('2026-12-04', 1750, 50), f('2026-12-05', 2000, 50)];
  assert.deepEqual(F.odometerKmpl(wrong, '2026-12-01', '2026-12-31'), { km: 500, litres: 100, windows: 2, kmpl: 5 });
  assert.equal(F.odometerKmpl([f('2026-12-01', 1000, 50)], '2026-12-01', '2026-12-31').kmpl, null);
  assert.equal(F.odometerKmpl([], '2026-12-01', '2026-12-31').kmpl, null);
});

test('mis: mileage and excess fuel do not depend on trips being entered', async () => {
  const bus = row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001', Vehicle_Type: 'Bus', Status: 'Active', Benchmark_KMPL: 5 });
  const none = row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 0002', Vehicle_Type: 'Bus', Status: 'Active', Benchmark_KMPL: 5 });
  const fuel = (id, veh, d, km) => row('fuel', { Fuel_ID: id, Transaction_Date: d, Vehicle_ID: veh, Product_Type: 'DIESEL', Quantity: 100, Total_Amount: 10000, Odometer_KM: km });
  const names = ['drivers', 'fastag', 'food', 'maintenance', 'otherExpenses', 'tyres', 'accidents', 'budgets', 'settings', 'cleaning', 'cleaningMonths', 'overtime'];
  const tabs = Object.fromEntries(names.map((n) => [getTab(n).tab, [W(n)]]));
  tabs.Vehicle_Master = [W('vehicles'), bus, none];
  tabs.Trip_Transactions = [W('trips'), row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-12-02', Vehicle_ID: 'VEH-9001', Start_KM: 1000, Closing_KM: 1050, Total_KM: 50 })];
  tabs.Fuel_Transactions = [W('fuel'), fuel('FUL-1', 'VEH-9001', '2026-12-01', 1000), fuel('FUL-2', 'VEH-9001', '2026-12-05', 1480), fuel('FUL-3', 'VEH-9002', '2026-12-05', '')];
  const mis = createMisService({ db: createDb({ client: createFakeSheets(tabs), clock: () => NOW }), clock: () => NOW });
  const r = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(r.kpis.kmpl.value, 4.8); // 480 KM ÷ 100 L, not 50 trip KM ÷ 300 L
  assert.equal(r.kpis.excessFuelCost.value, 400); // 4 L over the benchmark × ₹100
  const b = r.vehicles.find((v) => v.Vehicle_ID === 'VEH-9002');
  assert.deepEqual([b.kmpl, b.excessCost], [null, null]); // no odometer and no trips → N/A, not all of its fuel
});

test('mis formulas: full-to-full skips missed fills and counts only stretches ending in the period (28 Dec 2026)', () => {
  const fills = [
    { d: '2026-11-25', km: 1000, litres: 50, full: true },
    { d: '2026-12-02', km: 1400, litres: 80, full: true }, // 400 KM ÷ 80 L – ends in December
    { d: '2026-12-10', km: 3400, litres: 90, full: true }, // jump of 2,000 KM: a fill is missing – skipped
    { d: '2026-12-15', km: 3800, litres: 100, full: true }, // 400 KM ÷ 100 L
    { d: '2026-12-15', km: 3800, litres: 10, full: true }, // second bill at the same fill joins that stretch
  ];
  const dec = F.fullTankKmpl(fills, '2026-12-01', '2026-12-31');
  assert.deepEqual([dec.km, dec.litres, dec.windows], [800, 190, 2]);
  // November alone: no stretch ends there
  assert.equal(F.fullTankKmpl(fills, '2026-11-01', '2026-11-30').kmpl, null);
});

test('mis: buses / GV / tankers count as full tank unless marked No; odometer problems are listed (28 Dec 2026)', async () => {
  const { createDb } = require('../src/db');
  const { createFakeSheets } = require('./helpers/fakeSheets');
  const { TABS, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
  const tabs = {};
  for (const def of Object.values(TABS)) tabs[def.tab] = [[...def.columns, ...((def.kind === 'master' || def.kind === 'transaction') ? SYSTEM_COLUMNS.filter((c) => !def.columns.includes(c)) : [])]];
  const add = (entity, rec) => { const head = tabs[TABS[entity].tab][0]; tabs[TABS[entity].tab].push(head.map((c) => (c === 'Is_Deleted' ? 'FALSE' : c === 'Version' ? 1 : rec[c] ?? ''))); };
  add('vehicles', { Vehicle_ID: 'VEH-1', Vehicle_No: 'BUS 1', Vehicle_Type: 'Bus', Status: 'Active' });
  add('vehicles', { Vehicle_ID: 'VEH-2', Vehicle_No: 'GV 2', Vehicle_Type: 'Gv', Status: 'Active' });
  const fuel = (id, d, v, km, l, full = '') => add('fuel', { Fuel_ID: id, Transaction_Date: d, Vehicle_ID: v, Product_Type: 'DIESEL', Quantity: l, Total_Amount: l * 90, Odometer_KM: km, Full_Tank: full });
  fuel('F1', '2026-12-01', 'VEH-1', 10000, 100);
  fuel('F2', '2026-12-05', 'VEH-1', 10500, 100); // 500 ÷ 100 = 5
  fuel('F3', '2026-12-08', 'VEH-1', 10300, 50); // lower than the fill before
  fuel('F4', '2026-12-12', 'VEH-1', 12500, 60); // jump of 2,200 KM
  fuel('F5', '2026-12-14', 'VEH-1', '', 40); // no odometer
  fuel('G1', '2026-12-01', 'VEH-2', 5000, 50);
  fuel('G2', '2026-12-04', 'VEH-2', 5300, 50, 'No'); // marked not full: its litres join the next stretch
  fuel('G3', '2026-12-09', 'VEH-2', 5600, 50); // 600 KM ÷ 100 L = 6
  const mis = createMisService({ db: createDb({ client: createFakeSheets(tabs), clock: () => NOW }), clock: () => NOW });
  const r = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  const bus = r.vehicles.find((v) => v.Vehicle_ID === 'VEH-1');
  const gv = r.vehicles.find((v) => v.Vehicle_ID === 'VEH-2');
  assert.equal(gv.fullTankKmpl, 6);
  assert.ok(bus.fullTankKmpl > 0); // computed without any Full_Tank marks
  const finds = r.odometerChecks.filter((c) => c.Vehicle_No === 'BUS 1').map((c) => [c.id, c.finding]);
  assert.deepEqual(finds, [['F3', 'Lower than the fill before'], ['F4', 'Jump of 2,200 KM – a fill may be missing'], ['F5', 'No odometer on the bill']]);
});

test('mis: driver salary from the salary registers – earned gross, estimate after the last register, master before', async () => {
  const sal = (m, d, fixed, earned) => ({ Salary_Month: m, Driver_ID: d, Fixed_Gross: fixed, Earned_Gross: earned });
  const mis = setup({ salary: [sal('2026-10', 'DRV-9001', 20000, 18000), sal('2026-11', 'DRV-9001', 21000, 19000), sal('2026-11', 'DRV-9050', 9000, 5000), sal('2026-11', 'DRV-9060', 15000, 15000)], carDriver: true });
  // November has a register: every driver paid that month, earned gross (a driver who left still counts)
  const nov = await mis.summary({ from: '2026-11-01', to: '2026-11-30' });
  assert.equal(nov.kpis.driverSalary.value, 24000);
  assert.deepEqual(nov.salaryBasis, { earned: ['2026-11'], estimated: [], master: [] });
  assert.equal(nov.kpis.employeeCost.value, 24000);
  // December not uploaded yet: active drivers at their latest fixed gross (21,000), not the old master figure
  const dec = await mis.summary({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(dec.kpis.driverSalary.value, 21000);
  assert.deepEqual(dec.salaryBasis, { earned: [], estimated: ['2026-12'], master: [] });
  // Half a month of a register month is half its earned gross
  const half = await mis.summary({ from: '2026-10-01', to: '2026-10-15' });
  assert.equal(half.kpis.driverSalary.value, Math.round((18000 * 15 / 31) * 100) / 100);
  // Before the first register: the driver master figure, as before
  const sep = await mis.summary({ from: '2026-09-01', to: '2026-09-30' });
  assert.equal(sep.kpis.driverSalary.value, 15500);
  assert.deepEqual(sep.salaryBasis.master, ['2026-09']);
  // Month by month trend uses each month's own salary
  assert.equal(nov.trend.find((m) => m.month === '2026-11').fixed, 24000 + 32000);
});

test('ALL BUSES bills are shared over the counted buses by trip KM (29 Dec 2026)', async () => {
  const before = await setup().summary({ from: '2026-12-01', to: '2026-12-31' });
  const r = await setup({ allBuses: true }).summary({ from: '2026-12-01', to: '2026-12-31' });
  const m = (x, id) => x.vehicles.find((v) => v.Vehicle_ID === id).maintenance;
  assert.equal(m(r, 'VEH-9001') - m(before, 'VEH-9001'), 500); // 500 of 900 KM
  assert.equal(m(r, 'VEH-9002') - m(before, 'VEH-9002'), 400); // 400 of 900 KM
  assert.equal(r.kpis.operatingCost.value - before.kpis.operatingCost.value, 900); // whole bill counted once
});
